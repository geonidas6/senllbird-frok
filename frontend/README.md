# Sellbird frontend boundary

The shipped UI remains the mature dashboard in `sellbird/web/`. New browser
API calls should use `src/api.js`, which is a same-origin client for the
contract in `../backend/openapi.json`. The production adapter serves both from
one ASGI origin, so `/api/*` never needs a browser-side CORS exception.
