# CineTrack

A film and television diary covering Egyptian and international cinema, built on live data from TMDB.

## Files

| File | Purpose |
|---|---|
| `index.html` | Page shell: header, navigation and footer |
| `style.css` | Dark, black and gold design |
| `app.js` | The app: TMDB client with caching, home rows, discovery, title, person and franchise pages, library, stats, platforms, connections and reviews |
| `config.js` | Your TMDB Read Access Token, plus the default region and language |
| `data.js` | The old 99-title catalogue, kept only so backups from the first version can still be restored |

## Run locally

```bash
cd cinetrack && python3 -m http.server 8765
```

Then open http://localhost:8765.

## Host it

It is a static site with no build step. Upload the folder to any static host, such as GitHub Pages, Netlify, Cloudflare Pages or Vercel.

The token in `config.js` is read-only, but every visitor can see it. Use a token made for this site, and regenerate it on themoviedb.org (Settings → API) if it leaks.

## Data

- Titles, people, franchises, images, trailers and reviews come from TMDB.
- Streaming availability for your country comes from JustWatch through TMDB.
- Services that JustWatch doesn't list, such as WATCH IT, are tracked with manual logging or list import.
- IMDb scores are optional: add an OMDb key as `omdbKey` in `config.js`.

Your watchlist, history, ratings, follows and reviews are saved in this browser. Use the backup on your profile page to move them to another browser.

This product uses the TMDB API but is not endorsed or certified by TMDB.
