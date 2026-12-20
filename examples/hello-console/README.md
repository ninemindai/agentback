# hello-console

> The unified developer console: context explorer + REST/OpenAPI explorer + MCP inspector composed behind one shell at `/console`.

A hybrid REST + MCP app (same `echo`/`add` shape as
[`hello-hybrid`](../hello-hybrid)) where a single `installConsole(app, {...})`
call mounts every dev surface under one UI instead of installing each explorer
separately.

## Run

```bash
pnpm build              # from the repo root
pnpm -F hello-console start
```

Then open <http://127.0.0.1:3000/console/>.

## Surfaces

| Route                         | What it is                         |
| ----------------------------- | ---------------------------------- |
| `GET /console/`               | the unified console shell          |
| `GET /context-explorer/api/*` | context panel API (DI bindings)    |
| `GET /explorer/`              | REST panel (Swagger UI, iframed)   |
| `GET /mcp-inspector/api/*`    | MCP panel API                      |
| `POST /mcp`                   | MCP Streamable HTTP transport      |
| `GET /consent`                | the page `share_calendar` links to |
| `POST /consent/grant`         | the page's **Allow** button        |

## Try a URL question (`elicit.url`)

`share_calendar` needs the user to grant access on a page. It asks the client
to open that page instead of putting the link in its result, so the model
never sees the link. No credentials are needed: the page is a route of this
app.

1. Start the app and open <http://127.0.0.1:3000/console/>. Open the **MCP**
   panel.
2. Run `share_calendar`. The inspector shows the question with the link.
3. Open the link and press **Allow**. Opening the page grants nothing: a
   link preview or a prefetch sends a GET too, so the grant is a POST.
4. Press **Answer**. The tool runs again from the top, finds the grant, and
   returns the events.
5. Run `share_calendar` again. It returns at once and asks nothing, because
   the tool looks the grant up before it asks.

Press **Answer** without opening the link to see the other path: the tool
returns `consent_pending` (retryable). **Answer** means "I agree to open the
link". It does not mean the page finished its work, so the tool checks again
after it asks. Press **Remove access** on the page to start over.

The page is a demo. It has one user, kept in memory. A real consent page
signs the user in, ties the grant to one request with a single-use value in
the URL, and protects its POST against cross-site requests.

The tool body in [`src/index.ts`](src/index.ts) is the pattern to copy: look
the outcome up, ask only when it is missing, look it up again, and fail with a
retryable error when it is still missing.
