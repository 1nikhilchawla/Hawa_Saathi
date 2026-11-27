// Lighthouse CI: every route of the built app served by FastAPI must score at least 95 for
// accessibility and keep cumulative layout shift under 0.1.
module.exports = {
  ci: {
    collect: {
      startServerCommand: 'cd .. && uv run uvicorn app.main:app --host 127.0.0.1 --port 8001 --workers 1 --no-server-header',
      startServerReadyPattern: 'Uvicorn running',
      url: ['profile', 'today', 'ask', 'rwa', 'help'].map((route) => `http://127.0.0.1:8001/#/${route}`),
      numberOfRuns: 1,
      settings: { onlyCategories: ['accessibility', 'best-practices', 'performance'], chromeFlags: '--headless=new' },
    },
    assert: {
      assertions: {
        // LHCI drops the #fragment, so the five routes share one URL: judge the worst run.
        'categories:accessibility': ['error', { minScore: 0.95, aggregationMethod: 'pessimistic' }],
        'cumulative-layout-shift': ['error', { maxNumericValue: 0.1, aggregationMethod: 'pessimistic' }],
      },
    },
    upload: { target: 'filesystem', outputDir: '.lighthouseci' },
  },
};
