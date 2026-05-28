import { useEffect, useMemo, useState } from 'react'

const STAGES = {
  upload: 'upload',
  loading: 'loading',
  quiz: 'quiz',
  score: 'score',
}

const validateQuizPayload = (payload, requestedCount) => {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Le JSON généré est invalide.')
  }

  if (payload.status === 'refusal') {
    throw new Error(payload.error || 'Le modèle a refusé de générer un quiz fiable depuis ce document.')
  }

  if (payload.status !== 'ok' || !Array.isArray(payload.questions)) {
    throw new Error('Le format JSON reçu ne correspond pas au schéma attendu.')
  }

  const questions = payload.questions.slice(0, requestedCount).map((question, index) => {
    const { prompt, options, answerIndex, explanation, sourceQuote } = question || {}

    if (typeof prompt !== 'string' || !prompt.trim()) {
      throw new Error(`Question ${index + 1}: champ "prompt" manquant ou invalide.`)
    }
    if (!Array.isArray(options) || options.length < 2 || options.some((option) => typeof option !== 'string')) {
      throw new Error(`Question ${index + 1}: options invalides.`)
    }
    if (!Number.isInteger(answerIndex) || answerIndex < 0 || answerIndex >= options.length) {
      throw new Error(`Question ${index + 1}: answerIndex invalide.`)
    }
    if (typeof explanation !== 'string' || !explanation.trim()) {
      throw new Error(`Question ${index + 1}: explication manquante.`)
    }
    if (typeof sourceQuote !== 'string' || sourceQuote.trim().length < 8) {
      throw new Error(`Question ${index + 1}: sourceQuote manquant.`)
    }

    return {
      id: `q-${index + 1}`,
      prompt: prompt.trim(),
      options: options.map((option) => option.trim()),
      answerIndex,
      explanation: explanation.trim(),
      sourceQuote: sourceQuote.trim(),
    }
  })

  if (!questions.length) {
    throw new Error('Aucune question exploitable n\'a été générée.')
  }

  return {
    summary: typeof payload.documentSummary === 'string' ? payload.documentSummary.trim() : '',
    questions,
  }
}

function App() {
  const [stage, setStage] = useState(STAGES.upload)
  const [file, setFile] = useState(null)
  const [questionCount, setQuestionCount] = useState(10)
  const [error, setError] = useState('')
  const [documentName, setDocumentName] = useState('')
  const [documentSummary, setDocumentSummary] = useState('')
  const [questions, setQuestions] = useState([])
  const [currentIndex, setCurrentIndex] = useState(0)
  const [answers, setAnswers] = useState([])
  const [revealedHints, setRevealedHints] = useState([])
  const [revealedExplanations, setRevealedExplanations] = useState([])

  const currentQuestion = questions[currentIndex]

  const score = useMemo(
    () =>
      questions.reduce((sum, question, index) => {
        const userAnswer = answers[index]
        return sum + (userAnswer === question.answerIndex ? 1 : 0)
      }, 0),
    [answers, questions],
  )

  useEffect(() => {
    if (error) {
      setError('')
    }
  }, [file, questionCount])

  const resetQuiz = () => {
    setStage(STAGES.upload)
    setQuestions([])
    setAnswers([])
    setCurrentIndex(0)
    setDocumentSummary('')
    setDocumentName('')
    setFile(null)
    setRevealedHints([])
    setRevealedExplanations([])
  }

  const getQuestionHint = (question) => {
    const quoteHint = question.sourceQuote?.trim()
    if (quoteHint) {
      return `Indice document: ${quoteHint.slice(0, 140)}${quoteHint.length > 140 ? '...' : ''}`
    }

    const explanationHint = question.explanation?.trim() || ''
    return `Indice: ${explanationHint.slice(0, 120)}${explanationHint.length > 120 ? '...' : ''}`
  }

  const handleGenerateQuiz = async (event) => {
    event.preventDefault()
    setError('')

    if (!file) {
      setError('Veuillez importer un document PDF ou texte avant de générer le quiz.')
      return
    }

    setStage(STAGES.loading)

    try {
      const formData = new FormData()
      formData.append('file', file)
      formData.append('question_count', String(questionCount))

      const response = await fetch('/api/generate-quiz', {
        method: 'POST',
        body: formData,
      })

      const payload = await response.json().catch(() => null)

      if (!response.ok) {
        const detail = payload?.detail || 'Le serveur Python a retourné une erreur.'
        throw new Error(detail)
      }

      const validatedQuiz = validateQuizPayload(payload, questionCount)

      setDocumentName(file.name)
      setDocumentSummary(validatedQuiz.summary)
      setQuestions(validatedQuiz.questions)
      setAnswers(Array(validatedQuiz.questions.length).fill(null))
      setRevealedHints(Array(validatedQuiz.questions.length).fill(false))
      setRevealedExplanations(Array(validatedQuiz.questions.length).fill(false))
      setCurrentIndex(0)
      setStage(STAGES.quiz)
    } catch (err) {
      setStage(STAGES.upload)
      setError(err instanceof Error ? err.message : 'Une erreur est survenue pendant la génération.')
    }
  }

  const handleAnswerSelection = (selectedIndex) => {
    setAnswers((previous) => {
      if (previous[currentIndex] !== null && previous[currentIndex] !== undefined) {
        return previous
      }

      const next = [...previous]
      next[currentIndex] = selectedIndex
      return next
    })
  }

  const handleNextQuestion = () => {
    if (currentIndex >= questions.length - 1) {
      setStage(STAGES.score)
      return
    }
    setCurrentIndex((previous) => previous + 1)
  }

  const handleRevealHint = () => {
    setRevealedHints((previous) => {
      const next = [...previous]
      next[currentIndex] = true
      return next
    })
  }

  const handleToggleExplanation = () => {
    setRevealedExplanations((previous) => {
      const next = [...previous]
      next[currentIndex] = !next[currentIndex]
      return next
    })
  }

  const selectedAnswer = answers[currentIndex]
  const hasAnsweredCurrent = selectedAnswer !== null && selectedAnswer !== undefined
  const isCurrentAnswerCorrect = hasAnsweredCurrent && selectedAnswer === currentQuestion?.answerIndex

  return (
    <main className="relative mx-auto min-h-screen max-w-4xl px-4 py-8 sm:px-8">
      <div className="absolute inset-0 -z-10 overflow-hidden">
        <div className="blob blob-cyan" />
        <div className="blob blob-sand" />
      </div>

      <header className="mb-8 text-center sm:mb-10">
        <h1 className="text-4xl font-bold text-slate-900 sm:text-5xl">cours2quiz</h1>
        <p className="mx-auto mt-3 max-w-2xl text-slate-600">Upload & Quiz.</p>
      </header>

      {stage === STAGES.upload && (
        <section className="card animate-fade-in">
          <form className="space-y-5" onSubmit={handleGenerateQuiz}>
            <div>
              <label className="mb-2 block text-sm font-semibold text-slate-700" htmlFor="document">
                Document source (PDF ou TXT)
              </label>
              <input
                id="document"
                type="file"
                accept=".pdf,.txt,.md,text/plain,application/pdf,text/markdown"
                onChange={(event) => setFile(event.target.files?.[0] || null)}
                className="input file:mr-4 file:rounded-full file:border-0 file:bg-cyan-100 file:px-4 file:py-2 file:text-sm file:font-semibold file:text-cyan-900"
              />
            </div>

            <div>
              <label className="mb-2 block text-sm font-semibold text-slate-700" htmlFor="questionCount">
                Nombre de questions
              </label>
              <input
                id="questionCount"
                type="number"
                min={3}
                max={30}
                value={questionCount}
                onChange={(event) => setQuestionCount(Math.max(3, Math.min(30, Number(event.target.value) || 10)))}
                className="input w-32"
              />
            </div>

            {error && <p className="rounded-xl bg-rose-100 px-4 py-3 text-sm font-medium text-rose-800">{error}</p>}

            <button type="submit" className="btn-primary">
              Générer le Quiz
            </button>
          </form>
        </section>
      )}

      {stage === STAGES.loading && (
        <section className="card flex min-h-[260px] flex-col items-center justify-center text-center animate-fade-in">
          <div className="spinner" aria-label="Chargement" />
          <p className="mt-4 text-lg font-semibold text-slate-800">Création du quiz en cours...</p>
          <p className="mt-2 max-w-md text-sm text-slate-600">Le modèle analyse le document et génère des questions strictement liées au contenu.</p>
        </section>
      )}

      {stage === STAGES.quiz && currentQuestion && (
        <section className="card animate-fade-in">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm font-semibold uppercase tracking-[0.2em] text-slate-500">
              Question {currentIndex + 1} / {questions.length}
            </p>
            <p className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-900">Source: {documentName}</p>
          </div>

          {documentSummary && (
            <p className="mb-5 rounded-xl bg-slate-100 px-4 py-3 text-sm text-slate-700">Résumé: {documentSummary}</p>
          )}

          <h2 className="mb-5 text-2xl font-bold leading-tight text-slate-900">{currentQuestion.prompt}</h2>

          <div className="space-y-3">
            {currentQuestion.options.map((option, index) => {
              const selected = selectedAnswer === index
              const isCorrectOption = index === currentQuestion.answerIndex
              const optionStateClass = !hasAnsweredCurrent
                ? selected
                  ? 'option-selected'
                  : ''
                : isCorrectOption
                  ? 'option-correct'
                  : selected
                    ? 'option-wrong'
                    : 'option-neutral-after-answer'

              return (
                <button
                  key={`${currentQuestion.id}-${option}`}
                  type="button"
                  onClick={() => handleAnswerSelection(index)}
                  className={`option ${optionStateClass}`}
                >
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-slate-300 bg-white text-sm font-semibold text-slate-700">
                    {String.fromCharCode(65 + index)}
                  </span>
                  <span className="text-left">{option}</span>
                </button>
              )
            })}
          </div>

          {hasAnsweredCurrent && (
            <p className={`mt-4 rounded-xl px-4 py-3 text-sm font-semibold ${isCurrentAnswerCorrect ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'}`}>
              {isCurrentAnswerCorrect ? 'Bonne réponse' : 'Mauvaise réponse'}
            </p>
          )}

          <div className="mt-5 flex flex-wrap items-center gap-3">
            <button type="button" onClick={handleRevealHint} className="btn-secondary">
              Indice
            </button>

            {hasAnsweredCurrent && (
              <button
                type="button"
                onClick={handleToggleExplanation}
                className="btn-secondary"
              >
                {revealedExplanations[currentIndex] ? 'Masquer explication' : 'Voir explication'}
              </button>
            )}
          </div>

          {revealedHints[currentIndex] && (
            <p className="mt-4 rounded-xl bg-cyan-50 px-4 py-3 text-sm text-cyan-900">
              {getQuestionHint(currentQuestion)}
            </p>
          )}

          {revealedExplanations[currentIndex] && (
            <p className="mt-3 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
              Explication: {currentQuestion.explanation}
            </p>
          )}

          <div className="mt-6 flex justify-end">
            <button
              type="button"
              onClick={handleNextQuestion}
              disabled={answers[currentIndex] === null || answers[currentIndex] === undefined}
              className="btn-primary disabled:cursor-not-allowed disabled:bg-slate-300"
            >
              {currentIndex === questions.length - 1 ? 'Voir mon score' : 'Question suivante'}
            </button>
          </div>
        </section>
      )}

      {stage === STAGES.score && (
        <section className="card animate-fade-in">
          <h2 className="text-3xl font-bold text-slate-900">Résultat final</h2>
          <p className="mt-3 text-lg text-slate-700">
            Vous avez obtenu <span className="font-bold text-cyan-800">{score}</span> / {questions.length}
          </p>

          <div className="mt-6 space-y-4">
            {questions.map((question, index) => {
              const userAnswer = answers[index]
              const isCorrect = userAnswer === question.answerIndex
              return (
                <article key={question.id} className="rounded-2xl border border-slate-200 bg-white/80 p-4">
                  <p className="font-semibold text-slate-900">{index + 1}. {question.prompt}</p>
                  <p className={`mt-2 text-sm font-medium ${isCorrect ? 'text-emerald-700' : 'text-rose-700'}`}>
                    {isCorrect ? 'Bonne réponse' : 'Réponse incorrecte'}
                  </p>
                  <p className="mt-1 text-sm text-slate-700">Votre réponse: {userAnswer !== null && userAnswer !== undefined ? question.options[userAnswer] : 'Aucune'}</p>
                  <p className="text-sm text-slate-700">Bonne réponse: {question.options[question.answerIndex]}</p>
                  <p className="mt-1 text-sm text-slate-600">Explication: {question.explanation}</p>
                </article>
              )
            })}
          </div>

          <div className="mt-6 flex justify-end">
            <button type="button" className="btn-primary" onClick={resetQuiz}>
              Recommencer
            </button>
          </div>
        </section>
      )}
    </main>
  )
}

export default App
