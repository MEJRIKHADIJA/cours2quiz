import json
import os
import re
import unicodedata
from io import BytesIO
from typing import Any

from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pypdf import PdfReader
import requests

load_dotenv()

app = FastAPI(title="Cours2Quiz API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

GROQ_ENDPOINT = "https://api.groq.com/openai/v1/chat/completions"
GROQ_MODEL = "llama-3.3-70b-versatile"


def normalize_whitespace(value: str) -> str:
    return re.sub(r"\s+", " ", value).strip()


def normalize_for_match(value: str) -> str:
    lowered = value.lower()
    decomposed = unicodedata.normalize("NFKD", lowered)
    without_accents = "".join(char for char in decomposed if not unicodedata.combining(char))
    no_punctuation = re.sub(r"[^a-z0-9\s]", " ", without_accents)
    return normalize_whitespace(no_punctuation)


def quote_is_grounded_in_document(source_quote: str, normalized_doc_for_match: str) -> bool:
    quote_for_match = normalize_for_match(source_quote)
    if len(quote_for_match) < 8:
        return False

    # Direct normalized inclusion is the strongest signal.
    if quote_for_match in normalized_doc_for_match:
        return True

    quote_tokens = [token for token in quote_for_match.split() if len(token) > 2]
    if len(quote_tokens) < 4:
        return False

    # Fallback: verify contiguous chunks from the quote still exist in the document
    # after normalization differences introduced by PDF extraction.
    max_chunk = min(8, len(quote_tokens))
    for chunk_size in range(max_chunk, 3, -1):
        for start in range(0, len(quote_tokens) - chunk_size + 1):
            chunk = " ".join(quote_tokens[start : start + chunk_size])
            if chunk in normalized_doc_for_match:
                return True

    return False


def extract_json(raw_content: str) -> str:
    if not raw_content:
        raise HTTPException(status_code=502, detail="Réponse vide reçue depuis Groq.")

    fenced_match = re.search(r"```(?:json)?\s*([\s\S]*?)```", raw_content, re.IGNORECASE)
    if fenced_match:
        return fenced_match.group(1).strip()

    first_brace = raw_content.find("{")
    last_brace = raw_content.rfind("}")
    if first_brace >= 0 and last_brace > first_brace:
        return raw_content[first_brace : last_brace + 1]

    return raw_content.strip()


def parse_document(file_bytes: bytes, filename: str) -> str:
    lower_name = filename.lower()

    if lower_name.endswith(".pdf"):
        reader = PdfReader(BytesIO(file_bytes))
        text_parts = [(page.extract_text() or "") for page in reader.pages]
        return normalize_whitespace("\n".join(text_parts))

    if lower_name.endswith(".txt") or lower_name.endswith(".md"):
        return normalize_whitespace(file_bytes.decode("utf-8", errors="ignore"))

    raise HTTPException(status_code=400, detail="Format non supporté. Utilisez un PDF, TXT ou MD.")


def validate_quiz_payload(payload: Any, document_text: str, requested_count: int) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise HTTPException(status_code=502, detail="Le JSON généré est invalide.")

    status = payload.get("status")
    if status == "refusal":
        raise HTTPException(
            status_code=400,
            detail=payload.get("error") or "Le modèle a refusé de générer un quiz fiable.",
        )

    questions = payload.get("questions")
    if status != "ok" or not isinstance(questions, list):
        raise HTTPException(status_code=502, detail="Le format JSON reçu ne correspond pas au schéma attendu.")

    normalized_doc_for_match = normalize_for_match(document_text)
    validated_questions = []

    for index, question in enumerate(questions[:requested_count]):
        if not isinstance(question, dict):
            raise HTTPException(status_code=502, detail=f"Question {index + 1}: structure invalide.")

        prompt = question.get("prompt")
        options = question.get("options")
        answer_index = question.get("answerIndex")
        explanation = question.get("explanation")
        source_quote = question.get("sourceQuote")

        if not isinstance(prompt, str) or not prompt.strip():
            raise HTTPException(status_code=502, detail=f"Question {index + 1}: prompt invalide.")
        if not isinstance(options, list) or len(options) < 2 or not all(isinstance(opt, str) for opt in options):
            raise HTTPException(status_code=502, detail=f"Question {index + 1}: options invalides.")
        if not isinstance(answer_index, int) or answer_index < 0 or answer_index >= len(options):
            raise HTTPException(status_code=502, detail=f"Question {index + 1}: answerIndex invalide.")
        if not isinstance(explanation, str) or not explanation.strip():
            raise HTTPException(status_code=502, detail=f"Question {index + 1}: explication manquante.")
        if not isinstance(source_quote, str) or len(source_quote.strip()) < 8:
            raise HTTPException(status_code=502, detail=f"Question {index + 1}: sourceQuote manquant.")

        if not quote_is_grounded_in_document(source_quote, normalized_doc_for_match):
            raise HTTPException(
                status_code=400,
                detail=f"Question {index + 1}: contenu refusé car non relié au document (source introuvable).",
            )

        validated_questions.append(
            {
                "id": f"q-{index + 1}",
                "prompt": prompt.strip(),
                "options": [opt.strip() for opt in options],
                "answerIndex": answer_index,
                "explanation": explanation.strip(),
                "sourceQuote": source_quote.strip(),
            }
        )

    if not validated_questions:
        raise HTTPException(status_code=400, detail="Aucune question exploitable n'a été générée.")

    return {
        "status": "ok",
        "documentSummary": str(payload.get("documentSummary", "")).strip(),
        "questions": validated_questions,
    }


def call_groq(document_text: str, question_count: int) -> dict[str, Any]:
    api_key = os.getenv("GROQ_API_KEY", "").strip()
    if not api_key:
        raise HTTPException(status_code=500, detail="GROQ_API_KEY manquante dans le fichier .env")

    clipped_document = document_text[:18000]

    system_prompt = (
        "You are a strict quiz generator. You must ONLY use facts from the provided document content. "
        "If the document is empty, unclear, or insufficient, return a refusal JSON. "
        "Never include external knowledge. Return valid JSON only."
    )

    user_prompt = f"""Generate {question_count} MCQ questions in French from this document.
Required JSON schema:
{{
  \"status\": \"ok\" | \"refusal\",
  \"error\": \"string when refusal\",
  \"documentSummary\": \"string\",
  \"questions\": [
    {{
      \"prompt\": \"string\",
      \"options\": [\"string\", \"string\", \"string\", \"string\"],
      \"answerIndex\": 0,
      \"explanation\": \"string\",
      \"sourceQuote\": \"exact quote copied from the document\"
    }}
  ]
}}

Rules:
- Questions must be answerable only from the document.
- If impossible, return {{\"status\":\"refusal\",\"error\":\"...\"}}.
- Do not output markdown.
- Keep answerIndex aligned with options.

Document:
{clipped_document}"""

    try:
        response = requests.post(
            GROQ_ENDPOINT,
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            json={
                "model": GROQ_MODEL,
                "temperature": 0.2,
                "response_format": {"type": "json_object"},
                "messages": [
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_prompt},
                ],
            },
            timeout=120,
        )
    except requests.RequestException as exc:
        raise HTTPException(status_code=502, detail=f"Impossible de joindre Groq: {exc}") from exc

    if response.status_code >= 400:
        raise HTTPException(status_code=502, detail=f"Erreur API Groq ({response.status_code}): {response.text}")

    data = response.json()
    content = data.get("choices", [{}])[0].get("message", {}).get("content", "")

    try:
        parsed = json.loads(extract_json(content))
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=502, detail="Le modèle a renvoyé un JSON invalide.") from exc

    return parsed


@app.post("/api/generate-quiz")
async def generate_quiz(file: UploadFile = File(...), question_count: int = Form(10)) -> dict[str, Any]:
    if question_count < 3 or question_count > 30:
        raise HTTPException(status_code=400, detail="question_count doit être compris entre 3 et 30.")

    file_bytes = await file.read()
    if not file_bytes:
        raise HTTPException(status_code=400, detail="Le document est vide.")

    document_text = parse_document(file_bytes, file.filename or "")
    if len(document_text) < 40:
        raise HTTPException(status_code=400, detail="Le document est trop court pour créer un quiz fiable.")

    payload = call_groq(document_text=document_text, question_count=question_count)
    return validate_quiz_payload(payload, document_text, question_count)
