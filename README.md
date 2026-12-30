<div align="center">

# 🎬 Cinephiles

**Rate, review and share the films and TV shows you watch.**

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-20232A?logo=react&logoColor=61DAFB)
![Node.js](https://img.shields.io/badge/Node.js_24-339933?logo=nodedotjs&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-DC382D?logo=redis&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-2496ED?logo=docker&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-yellow)

[Features](#-features) · [Quick start](#-quick-start) · [Deployment](#-deployment) · [Tests](#-tests)

</div>

Cinephiles is a social platform for people who love films and TV. Rate what you watch,
collect titles in lists and follow what other people are watching. The catalog comes from
[TMDB](https://www.themoviedb.org/), and the interface is available in Turkish and English.

![Home page with a featured film, popular titles, popular reviews, community lists and upcoming releases](docs/home.png)

## ✨ Features

### 🔍 Discover

- Search and filter films and TV shows, or browse trending, popular and upcoming titles.
- See the cast, trailers, similar titles and where to watch a title. Cinephiles does not
  stream films or shows itself.
- Open an actor's or director's page to see their filmography.

### ⭐ Reviews and lists

- Rate titles from 0.5 to 5 stars and write reviews. Reviews marked as spoilers stay
  hidden until opened.
- Like, comment on and report reviews.
- Keep Watched, Watchlist and Favorites lists, and create your own public or private
  lists. Drag items to reorder them.

### 👥 Community

- Follow people, see their reviews in your feed and mention them with `@username`.
- Show your favorite titles, actor and director on your profile.
- Get in-app notifications for follows, likes, comments, mentions and announcements.
- Block someone to stop them from following you, notifying you or commenting on your
  reviews.

### 🔐 Account

- Confirm your email address to open an account, and reset a forgotten password by email.
- Change your profile, email or password, or delete your account.
- Switch between dark and light themes.

### 🛠️ Administration

- Handle reported reviews and comments in a moderation queue.
- Manage users and content, in bulk if needed, and export them as CSV.
- View statistics and the audit log, and send announcements.

## 📸 Screenshots

| Film page | Profile |
|:---:|:---:|
| ![Film page with the plot, where to watch, cast, reviews, videos and similar titles](docs/content.png) | ![Profile page with statistics, favorite titles and artists, lists and reviews](docs/profile.png) |

## 🧱 Tech stack

| Category | Technology |
|----------|------------|
| Frontend | React, Vite, TypeScript, Tailwind CSS, React Query, Zustand, i18next |
| Backend | Node.js, Express, TypeScript, Prisma, Zod |
| Data | PostgreSQL, Redis, TMDB API |
| Tests | Vitest, Supertest |
| CI and images | GitHub Actions, Docker |

## 🚀 Quick start

### Prerequisites

- Node.js 24
- pnpm 9
- Docker
- A [TMDB API key](https://developer.themoviedb.org/docs/getting-started)

### 1. Install and configure

```sh
pnpm install
docker compose up -d                       # PostgreSQL and Redis
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```

In `backend/.env`, set these values:

| Variable | Value |
|----------|-------|
| `TMDB_API_KEY` | Your TMDB v3 API key |
| `JWT_ACCESS_SECRET` | Output of `openssl rand -hex 32` |
| `JWT_REFRESH_SECRET` | A second, different output of `openssl rand -hex 32` |

The two JWT secrets must differ and have at least 32 characters. The backend does not
start with the example values.

### 2. Prepare the database

```sh
pnpm --filter ./backend prisma:migrate
pnpm --filter ./backend seed               # optional sample data
```

### 3. Run

```sh
pnpm dev:backend                           # http://localhost:4000
pnpm dev:frontend                          # http://localhost:5173, in a second terminal
```

### Your first account

Without an SMTP server, emails are written to the backend's terminal. Open the
confirmation link from there after you register. Sample accounts get random passwords, so
register your own account. To make it an administrator, run
`pnpm --filter ./backend prisma:studio` and set its `role` to `ADMIN`.

## 📁 Project structure

```text
.
├── backend/
│   ├── prisma/        # database schema, migrations and seed
│   └── src/
│       ├── api/       # feature modules (auth, content, reviews, lists, ...)
│       ├── middleware/
│       ├── services/
│       └── utils/
├── frontend/
│   ├── public/locales/  # Turkish and English translations
│   └── src/
│       ├── api/       # API client
│       ├── features/
│       ├── pages/
│       └── components/
├── docs/              # screenshots
└── docker-compose.yml # local PostgreSQL and Redis
```

## 📦 Deployment

Each `v*` tag publishes signed backend and frontend images to GitHub Container Registry.
To run them:

- Run `pnpm --filter ./backend prisma:deploy` before you start a new version.
- Proxy `/api` and `/uploads` to the backend. The frontend image serves only static files.
- Serve both from the same site over HTTPS. Sessions do not work across different sites.
- Set `CORS_ORIGIN` and `WEB_APP_URL` to the frontend's address, and `APP_URL` to the
  backend's.
- Set the `SMTP_*` variables. Without them nobody can confirm an account in production.
  The mail server must support TLS.
- Set `TRUST_PROXY_HOPS` to the number of reverse proxies in front of the backend.
  Otherwise all visitors share one rate limit.
- Keep `/app/uploads` on a volume, or uploaded avatars are lost with the container.

## 🧪 Tests

The tests need no database, Redis or `.env` file.

```sh
pnpm test
pnpm lint
pnpm --filter ./backend typecheck
pnpm build
```

## 🎞️ Data source

This product uses the TMDB API but is not endorsed or certified by TMDB. Where-to-watch
data comes from JustWatch through TMDB.

## 🛡️ Security

To report a vulnerability, see [SECURITY.md](SECURITY.md).
# Cinephiles
# Cinephiles
# Cinephiles
