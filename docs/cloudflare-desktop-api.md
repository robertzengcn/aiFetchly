# Desktop API separation for the Workers website

Production login, pricing and browser links stay at https://www.aifetchly.com.
Native API requests use https://api.aifetchly.com, serving the existing Go
backend with the existing account/token database. Never put Cloudflare Access
credentials in desktop builds.

VITE_LOGIN_URL remains the website origin. VITE_API_BASE_URL is the dedicated API
origin, with no /api or /apis suffix. Production releases read the GitHub variable
VITE_API_BASE_URL_PROD (or the secret of that name). Test releases optionally read
VITE_API_BASE_URL_TEST. If absent, they keep VITE_LOGIN_URL_TEST/apis, preserving
the current test/Tunnel backend instead of silently selecting production.

The shared resolver supplies HttpClient, token refresh, desktop code exchange,
WebSockets, diagnostics uploads and AI extraction workers. It rejects invalid
explicit API configuration without trying a second host. Main and worker Vite
bundles embed the API URL; the shared packaged-worker environment forwards the
configured website and API addresses to dynamically configured workers.

Examples:

| Mode | VITE_LOGIN_URL | VITE_API_BASE_URL |
| --- | --- | --- |
| Production | https://www.aifetchly.com | https://api.aifetchly.com |
| Local Docker | Existing local website/Tunnel origin | http://localhost:8089 |
| Existing test build | Existing test website origin | Leave empty for /apis fallback |

New builds use /api/... on the dedicated API origin and
wss://api.aifetchly.com/api/ws/connect. Existing installed applications continue
using www.aifetchly.com/apis/api/... through the Worker compatibility gateway.
HTTP methods, bodies, application Authorization, streaming and socket upgrades
must remain supported until the old app versions are retired.

Run the focused endpoint, refresh, HTTP authorization and worker environment
unit suites. Packaging remains a CI/operator task: do not run electron-forge
package or make locally. The existing master release workflow builds Store
artifacts; distributing/submitting them follows the existing release process.
A GitHub variable change affects subsequent builds, not installed applications.

For rollback, clear VITE_API_BASE_URL_PROD before rebuilding to use the legacy
website /apis gateway. Do not automatically replay a failed write to a different
host, and retain the old gateway while supported applications still use it.

Validation for this change: seven focused Vitest suites passed (60 tests), with
zero TypeScript errors reported by the main-process checker. The renderer Vite
production build passed. A standalone main Vite build hits the existing Vue
parser configuration (Vue files parsed as JSX without the renderer plugin); the
normal Electron packaging pipeline remains the CI validation gate. No local
Forge packaging was run.
