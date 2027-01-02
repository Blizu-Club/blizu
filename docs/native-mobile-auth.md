# Native mobile authentication API

The native API is separate from browser cookie sessions. Native clients must never persist browser cookies or place access/refresh tokens in deep links.

## Email and password

- `POST /api/auth/native/login`: accepts `{email,password}`; returns `user`, `accessToken`, `refreshToken`, `tokenType: "Bearer"`, and `expiresIn`.
- `POST /api/auth/native/register`: accepts `name,email,password,city,role?,contact`; returns 201 with the same token pair and user.
- `GET /api/auth/native/providers`: reports which native providers are configured.

## Session lifecycle

- Access token lifetime: 15 minutes. Send it as `Authorization: Bearer <accessToken>`.
- Refresh token lifetime: 30 days. Store it only in the platform secure credential store.
- `POST /api/auth/native/refresh` accepts `{refreshToken}` and rotates it. Each refresh token is single-use. Reuse revokes its entire token family.
- `GET /api/auth/native/me` returns the current user and requires an access token.
- `POST /api/auth/native/logout` revokes the token family. Send the refresh token in the JSON body and the current access token as Bearer when available.
- Only SHA-256 hashes of opaque random tokens are stored. Browser cookie sessions are unchanged.

## Google Authorization Code + PKCE

Configuration:
- `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` (same server-side OAuth client credentials used by web sign-in).
- Add `GOOGLE_NATIVE_REDIRECT_URI` to the Google OAuth client's authorized redirect URIs. Default: `<APP_ORIGIN>/api/auth/native/google/callback`.
- The app's registered deep-link scheme is `blizu://`; callback route returns to `blizu://auth/google`.

Flow:
1. The app creates a random PKCE verifier (43–128 URL-safe characters) and S256 challenge.
2. POST `/api/auth/native/google/start` with `{codeChallenge}`. Keep the returned `state`; open `authorizationUrl` in the system browser.
3. Google redirects to the server callback. The server exchanges the Google code, validates signature, issuer, audience, expiry, email verification and nonce, then redirects to the app with a short-lived one-time handoff code and state. No app session token is placed in the URL.
4. The app POSTs `/api/auth/native/google/exchange` with `{state,code,codeVerifier}`. The server checks the app PKCE challenge and consumes the handoff once, returning the native token pair and user.
5. Cancelled or expired attempts must restart from step 2.

The Google callback URI must be registered in Google Cloud before enabling the provider in a deployed environment. Existing web Google callback remains unchanged.

## Telegram one-time bot handoff

Configuration requires `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, and `TELEGRAM_WEBHOOK_SECRET` with the webhook configured.

1. POST `/api/auth/native/telegram/prepare`. The response contains a cryptographically random `state`, a private `botUrl`, and expiry. The state is never put in the bot URL or message.
2. Open `botUrl` in Telegram and press Start. The bot confirms the Telegram identity and sends the user a message. The existing six-digit code remains available for the web flow.
3. The app polls `POST /api/auth/native/telegram/status` with `{state}`. The response reveals only whether the Telegram confirmation is ready.
4. Once confirmed, POST `/api/auth/native/telegram/finish` with `{state}`. The server atomically consumes the state-bound confirmation and returns the native token pair and user. A replay or expired state is rejected.
5. A failed or expired attempt requires a new prepare request.

## Security notes

- The app must open Google in the system browser, validate the returned state, and keep the PKCE verifier only in memory until exchange.
- Telegram's code is delivered to the Telegram account that confirmed the bot start; it is not an identity claim supplied by the app.
- Handoff codes are single-use and short-lived. Do not log them.
- Restricted accounts remain blocked. Google email collisions are not auto-merged; the user must sign in to the existing account and link Google from its profile.
- No wildcard CORS, weakened Origin/CSRF checks, or browser cookie changes are part of this API.
