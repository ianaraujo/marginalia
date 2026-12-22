# Marginalia

A single-reader companion for physical books. Import a DRM-free EPUB, type the last words you read, confirm the match and write Markdown notes at that location. There is no in-browser book reader. A trusted MCP client can read the book, search it and your notes, sync your place, and add notes.

## Local start

Requires Docker with Compose v2 or newer. From this directory:

```sh
docker compose up -d --build
docker compose logs -f app worker
```

Open **http://localhost:3000**. By default only loopback is published, the local library is unlocked, files live in the `library` volume and PostgreSQL in `database`. This trusts every user/process on the host. **Set `APP_PASSWORD` before use on a shared machine.** Keep the port private. `docker compose down` preserves data; `down -v` deletes it.

Use a dedicated development checkout without production secrets. Copy `.env.example` to `.env`, set permissions to `0600`, and rerun `docker compose up -d --build` to change settings. New libraries are empty. The worker backfills existing text and notes when Voyage is enabled. Do not use a production `.env` for local testing.

- **Add book** accepts EPUBs up to 50 MiB. The worker follows the OPF spine, excludes non-linear items and navigation, extracts headings, paragraphs, metadata and supported raster covers, and stores contiguous passages. Encrypted, image-only or malformed EPUBs are not supported. Extraction has expanded-size and text limits in `src/server/epub.ts`.
- **Sync progress** works best with 5–12 distinctive words ending at your stopping point. It ignores capitalization, punctuation and accents, matches across chunks, and offers a choice for repeated phrases. Inspect approximate matches before confirming; snippets may include unread material. Percentages are based on the extracted edition's text length (UTF-16 offsets), not printed pages. Front matter, different editions and chapter markup can affect results.
- **Notes** supports Markdown preview, task lists, quotes, code, tags, `[[term]]` search links, Ctrl/Cmd+B/I/K and Ctrl/Cmd+Enter. Drafts stay in this browser's local storage, including after logout; use a private browser profile. Saved notes belong to a book and retain their original anchor through edits and resyncs. **Timeline** orders notes by position. The book menu exports Markdown. Deleting a book also removes its notes, progress, indexed text and stored files.

## Storage, embeddings and jobs

| Setting | Behavior |
| --- | --- |
| `STORAGE=local` | App and worker share `/app/data` (or `DATA_DIR` if running Bun directly). |
| `STORAGE=r2` | Set `R2_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`. Use a private bucket and scoped object read/write credentials. Switching drivers does **not** migrate files. Copy `<uuid>.epub` and `<uuid>.cover` objects with unchanged names before switching. |
| `VOYAGE_API_KEY` | Enables `voyage-4-large`, 1,024-dimensional float vectors, document input for chunks and Markdown notes and query input for retrieval. Text and queries are sent to Voyage and may incur charges. Without a key, exact sync, lexical suggestions, PostgreSQL full-text search and all note features work locally. |

The Bun/Elysia app runs Drizzle migrations at startup and serves the Vite build, REST and MCP. The worker uses a leased PostgreSQL job queue with `SKIP LOCKED`, transactional extraction, resumable embedding batches, retries and startup backfill. Books become usable before all vectors are ready. Search combines per-book pgvector cosine ranking and PostgreSQL text rank. Unique exact sync matches take precedence; ambiguous or missing matches use vector retrieval when available. No synthetic embeddings are written in normal operation. Inspect `docker compose logs worker` for extraction or API errors.

## MCP

### ChatGPT web (OAuth 2.1)

1. On ChatGPT web, open **Plugins → + → Add custom MCP server** (called **Apps** or **Developer mode** in some workspaces). This requires permission to add custom servers.
2. Name it **Marginalia**, use the public server URL `https://marginalia.ianaraujo.com/mcp` (or your own HTTPS `APP_ORIGIN` followed by `/mcp`), and select **OAuth**. Choose **Client ID Metadata Document (CIMD)** or automatic registration. Leave static client credentials blank. Dynamic client registration (DCR) is also supported.
3. Create/install the plugin, sign in on the Marginalia domain, review the permissions and choose **Allow access**. Only approve requests you initiated yourself. Start a new chat and select `@Marginalia`. To revoke access, open **Agent access → Connected apps → Disconnect** in Marginalia.

The built-in authorization server is enabled when `APP_ORIGIN` and a valid `APP_PASSWORD` are configured. No extra provider or OAuth keys are needed. OAuth is restricted to [ChatGPT's documented metadata and callback URLs](https://developers.openai.com/apps-sdk/build/auth/). The public client uses authorization code + PKCE (S256), issuer identification, a single `library` scope, and a resource bound to the exact `/mcp` URL. This scope grants all seven tools, including full-book access and writes. Codes expire after five minutes. Access tokens last up to an hour and refresh tokens rotate on use. Reuse revokes the connection. Connections expire after 90 days or when disconnected. Secret values are stored only as hashes. OAuth tokens cannot authenticate to the browser REST API. Disconnecting does not erase data already sent to ChatGPT.

### Other clients (manual token)

Under **Agent access → Manual bearer token**, create a bearer token. The secret appears once and is stored hashed. Replacing/revoking it disconnects clients using the previous token. Configure a **Streamable HTTP** client for `http://localhost:3000/mcp` or the production HTTPS equivalent. Client configuration varies, for example:

```json
{
  "mcpServers": {
    "marginalia": {
      "type": "http",
      "url": "http://localhost:3000/mcp",
      "headers": { "Authorization": "Bearer <your-token>" }
    }
  }
}
```

Keep tokens in your client's secret store. Browser cookies are not accepted for MCP. The official TypeScript SDK runs a stateless POST transport. Tools:

- `list_books`, `get_progress(bookId)` — book ID, percentage, chapter, offset, last phrase and preceding context.
- `sync_progress(bookId, phrase)` — requires a unique normalized exact match. Agents are instructed to use only the reader's supplied quote, never guess.
- `read_book(bookId, start, count, fullBook?)` — contiguous passages, up to 16,000 UTF-16 units per request. Continue at the returned passage's `start + body.length`.
- `search(bookId, query, scope?, limit?, fullBook?)` — ranked book and/or note context for RAG. `scope` is `book`, `notes` or `both`.
- `read_notes(bookId, offset?)`, `write_note(bookId, markdown, position)` — newest first, 20 per page; writes require the current offset from `get_progress` and fail if it changed.

**Spoiler boundary:** the server sends a strict no-spoilers instruction on initialization. Ordinary tools exclude later notes and text; search only considers the read prefix of the boundary passage. `fullBook: true` deliberately permits private access to unread content on `read_book` and `search`. This is not a guarantee that an agent will comply. Only grant access to trusted agents: the token grants full-library access and writes, not a read-only or sandboxed role.

## Deployment and recovery

1. Use a private `.env` (`chmod 600 .env`). Set `COMPOSE_PROJECT_NAME=marginalia-production` for a new stack, `NODE_ENV=production`, `APP_ORIGIN=https://books.example.com`, `APP_PASSWORD` (16–1024 characters; use a strong unique value) and a strong `POSTGRES_PASSWORD`. Project names select distinct database and file volumes. For an existing installation keep the original project name and database credentials. Changing an environment variable does **not** update the PostgreSQL role. Production rejects an insecure origin or missing password. An out-of-policy app password keeps access locked, including existing sessions and tokens. Correct it privately, then run `docker compose up -d --no-deps --force-recreate --wait app`. Sessions expire after 14 days. Configure Voyage and R2 above. Do not print resolved Compose configuration or inspect container environments in shared logs.
2. In Cloudflare, add the domain and create a remotely managed Tunnel with a proxied public hostname `books.example.com` pointing to `http://app:3000`. Preserve the external Host, enforce HTTPS and bypass caching for `/api/*`, `/mcp`, `/.well-known/*` and `/oauth/*`. Set `TUNNEL_TOKEN`. Alternatively use your own TLS reverse proxy to the loopback port. Do not expose PostgreSQL. If adding Cloudflare Access, configure the MCP client to satisfy it too.
3. Set `R2_BACKUP_BUCKET` to a separate private bucket with its own `BACKUP_ACCESS_KEY_ID` and `BACKUP_SECRET_ACCESS_KEY`. Set `COMPOSE_PROFILES=backup,tunnel` to keep those services enabled. The backup service runs at startup and every 24 hours and retries failures after 15 minutes. Configure retention on the `marginalia/` prefix. Start app, worker, database and backup first. Check `/api/session` with the correct Host header for `password: true`, `locked: false`, `signedIn: false` before enabling user sign-in through the tunnel.

```sh
docker compose --profile backup up -d --build --wait db app worker backup
docker compose --profile tunnel up -d --no-deps tunnel
docker compose ps
# One additional backup:
docker compose run --rm backup --once
```

Each `marginalia/<UTC timestamp>/` contains a PostgreSQL 17 custom `database.dump`, copies of the referenced `files/<uuid>.epub` and `files/<uuid>.cover` objects, and a `SHA256SUMS` completion marker uploaded last. The inventory and dump use one PostgreSQL snapshot. The backup container reads objects via a worker-only Unix socket, never receiving the books bucket credentials. A missing object or failed upload prevents completion. Monitor for a new `SHA256SUMS` daily. Full daily copies use up to one library's worth of object storage per retained snapshot. This does not back up orphan objects, independent changes after the last backup, or protect against loss of the entire R2 account.

To restore, download a complete timestamp directory and check `sha256sum -c SHA256SUMS` **inside it**. Restore to a new project with an empty pgvector-enabled database. Copy `files/` contents to the target bucket root or local library volume under their original keys before enabling the app. The dump includes sensitive notes, book text, vectors, progress and token hashes; protect it accordingly. From the project directory, with `database.dump` available:

```sh
docker compose up -d --wait db
docker compose exec -T db pg_restore -U reader -d marginalia --exit-on-error --no-owner < database.dump
# Invalidate restored sessions, agent tokens and OAuth grants before starting the app:
docker compose exec -T db psql -U reader -d marginalia -c 'TRUNCATE tokens, oauth_grants, oauth_refresh_tokens'
docker compose up -d --build
```

## Development and verification

Bun 1.5 and Node 22+ for local tooling. `bun install --frozen-lockfile`, then `bun run dev` for frontend hot reload against the default Compose app. To run services outside Docker, set `DATABASE_URL` to a reachable PostgreSQL 17 + pgvector instance, run `bun run build && bun start`, then `bun run worker` separately. Migrations live in `drizzle/`; run `bun run generate` after editing `src/server/schema.ts`.

```sh
bun run typecheck
bun test
bun run build

# Disposable isolated stack with synthetic database rows; no EPUB upload.
APP_PORT=3301 APP_ORIGIN=http://127.0.0.1:3301 APP_PASSWORD=integration-only docker compose --env-file /dev/null -p marginalia-test up -d --build --wait
bun --no-env-file tests/integration.ts
bun --no-env-file tests/oauth.ts
# Optional: verifies the real public ChatGPT client document; no callback leaves the test machine
bun --no-env-file tests/oauth.ts --cimd
bunx playwright install chromium
bun run browser
docker compose --env-file /dev/null -p marginalia-test down -v
```

The integration suite targets only `marginalia-test-db-1` and port 3301. It exercises authentication, REST notes, phrase matching and the official MCP client with disposable SQL rows. Unit tests parse an in-memory ZIP. The browser tests cover the empty library, sign-in, OAuth consent with an intercepted callback, and disconnect. `tests/mock-voyage.ts` is an optional Bun preload for isolated embedding tests only. Never use it against your library.

DM Sans and Source Serif 4 are bundled from Fontsource under the SIL Open Font License.
