# CineTrack

A film and television diary covering Egyptian and international cinema, built on live data from TMDB.

## Files

| File | Purpose |
|---|---|
| `index.html` | Page shell: header, navigation and footer |
| `style.css` | Dark, black and gold design |
| `app.js` | The app: TMDB client with caching, home rows, discovery, title, person and franchise pages, library, stats, platforms, connections and reviews |
| `config.js` | Your TMDB Read Access Token, Firebase settings for accounts, and the default region and language |
| `firestore.rules` | Security rules that let each account read and write only its own data |
| `data.js` | The old 99-title catalogue, kept only so backups from the first version can still be restored |

## Run locally

```bash
cd cinetrack && python3 -m http.server 8765
```

Then open http://localhost:8765.

## Host it

It is a static site with no build step. Upload the folder to any static host, such as GitHub Pages, Netlify, Cloudflare Pages or Vercel.

The token in `config.js` is read-only, but every visitor can see it. Use a token made for this site, and regenerate it on themoviedb.org (Settings → API) if it leaks.

## Accounts (free, with Firebase)

When `config.js` has Firebase settings, everyone signs in with an email and password, and their list, history, ratings and reviews are saved to their own account. They then appear on any browser or phone where they sign in. Without Firebase settings, data stays in the browser.

1. Go to console.firebase.google.com, choose **Create a project**, and give it a name. You can switch off Google Analytics. The free Spark plan needs no card.
2. **Build → Authentication → Get started → Sign-in method → Email/Password → Enable → Save.**
3. **Build → Firestore Database → Create database**: pick a location near you (for example `europe-west1`), then **Start in production mode**.
4. In Firestore, open the **Rules** tab, replace everything with the contents of `firestore.rules`, and press **Publish**.
5. **Project settings** (gear icon) → **Your apps** → the web icon `</>` → register an app (no hosting needed). Copy `apiKey` and `projectId` into `config.js` under `firebase`.

The Firebase `apiKey` is not a secret: it only identifies the project. What protects each person's data is the rules from step 4. Optionally, you can limit the key to your site's address in Google Cloud Console → APIs & Services → Credentials.

Signing in on a second device merges changes made on both. Sign out on shared computers: signing out removes your data from that browser.

## Data

- Titles, people, franchises, images, trailers and reviews come from TMDB.
- Streaming availability for your country comes from JustWatch through TMDB.
- Services that JustWatch doesn't list, such as WATCH IT, are tracked with manual logging or list import.
- IMDb scores are optional: add an OMDb key as `omdbKey` in `config.js`.

With accounts switched on, data is saved in Cloud Firestore under each person's account. Without them, it is saved in the browser. Either way, the profile page can copy a backup and restore one.

This product uses the TMDB API but is not endorsed or certified by TMDB.
