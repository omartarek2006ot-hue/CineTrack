# CineTrack

A film and television diary covering Egyptian and international cinema, built on live data from TMDB.

## Files

| File | Purpose |
|---|---|
| `index.html` | Page shell: header, navigation and footer |
| `style.css` | Dark, black and gold design |
| `app.js` | The app: TMDB client with caching, home rows, discovery, title, person and franchise pages, library, stats, platforms, connections and reviews |
| `config.js` | Your TMDB Read Access Token, Supabase settings for accounts, and the default region and language |
| `supabase/schema.sql` | The accounts table and the security rules that let each account reach only its own data |
| `data.js` | The old 99-title catalogue, kept only so backups from the first version can still be restored |

## Run locally

```bash
cd cinetrack && python3 -m http.server 8765
```

Then open http://localhost:8765.

## Host it

It is a static site with no build step. Upload the folder to any static host, such as GitHub Pages, Netlify, Cloudflare Pages or Vercel.

The token in `config.js` is read-only, but every visitor can see it. Use a token made for this site, and regenerate it on themoviedb.org (Settings → API) if it leaks.

## Accounts (Supabase)

When `config.js` has a Supabase project, everyone signs in with an email and password, and their list, history, ratings and reviews are saved to their own account. They then appear on any browser or phone where they sign in. Leave `supabase` empty and data stays in the browser instead.

- The table, its row-level security and the "delete my account" function are in `supabase/schema.sql`. Each account can read and write only its own row; a visitor who isn't signed in can read nothing.
- The publishable key in `config.js` is public by design. Never put the secret or service-role key in this repository.
- Email confirmation is off, so new accounts work straight away. Password-reset emails use Supabase's built-in sender, which allows a few emails an hour.
- In Supabase, Authentication → URL Configuration lists the site address, so reset links bring people back to CineTrack.
- Changes made on two devices at once are merged. Signing out removes your data from that browser.

## Data

- Titles, people, franchises, images, trailers and reviews come from TMDB.
- Streaming availability for your country comes from JustWatch through TMDB.
- Services that JustWatch doesn't list, such as WATCH IT, are tracked with manual logging or list import.
- IMDb scores are optional: add an OMDb key as `omdbKey` in `config.js`.

With accounts switched on, data is saved in Supabase under each person's account. Without them, it is saved in the browser. Either way, the profile page can copy a backup and restore one.

This product uses the TMDB API but is not endorsed or certified by TMDB.
