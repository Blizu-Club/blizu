# Native mobile authentication API

This document describes the native bearer-session endpoints introduced for the Blizu mobile app. They are separate from the existing browser cookie-session endpoints.

## Email and password

### POST /api/auth/native/login

Request:

```json
{ "email": "user@example.com", "password": "a-long-password" }
```

Success returns `user`, `accessToken`, `refreshToken`, `tokenType: "Bearer"`, and `expiresIn` (seconds). Invalid credentials return the same generic 401 response as browser login. Restricted accounts remain blocked.

### POST /api/auth/native/register

Accepts the same fields and validation as browser registration: `name`, `email`, `password`, `city`, optional `role` (customer/provider), and `contact`. Returns 201 with the native token pair and user.

## Session lifecycle

- Access token lifetime: 15 minutes. Send it as `Authorization: Bearer <accessToken>`.
- Refresh token lifetime: 30 days. Store it only in the platform secure credential store; never in AsyncStorage or ordinary preferences.
- `POST /api/auth/native/refresh` accepts `{ "refreshToken": "..." }` and returns a new access/refresh pair. Every refresh token is single-use and rotated.
- Reusing a refresh token that has already been rotated revokes its entire token family.
- `GET /api/auth/native/me` returns the current user and requires an access token.
- `POST /api/auth/native/logout` revokes the token family. Send the refresh token in the JSON body; the current access token may also be supplied as a Bearer header.

Only SHA-256 token hashes are persisted. Access and refresh tokens are opaque random values, not JWTs. Browser cookie sessions are unchanged.

## Google and Telegram

Native Google and Telegram sign-in are not enabled by this first API slice. They require provider-specific, server-verified handoff attempts, state/PKCE binding, short-lived one-time exchange codes, and callback configuration. Do not pass browser cookies to the app, accept identity claims from an untrusted deep link, or place long-lived tokens in callback URLs. The native UI must keep those providers disabled until those flows are implemented and tested.
