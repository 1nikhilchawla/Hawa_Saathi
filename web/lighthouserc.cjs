// Lighthouse CI: accessibility score of the built app served by FastAPI must be at least 95.
module.exports = {
  ci: {
    collect: {
      startServerCommand: 'cd .. && uv run uvicorn app.main:app --host 127.0.0.1 --port 8001 --workers 1',
      startServerReadyPattern: 'Uvicorn running',
      url: ['http://127.0.0.1:8001/'],
      numberOfRuns: 1,
      settings: { onlyCategories: ['accessibility', 'best-practices'], chromeFlags: '--headless=new' },
    },
    assert: {
      assertions: {
        'categories:accessibility': ['error', { minScore: 0.95 }],
      },
    },
    upload: { target: 'filesystem', outputDir: '.lighthouseci' },
  },
};
