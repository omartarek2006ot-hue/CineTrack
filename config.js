// CineTrack settings. The TMDB "API Read Access Token" (v4) works for every call CineTrack makes.
// Anyone who opens the site can see this token, as with any site that calls TMDB from the browser;
// it only grants read access. Regenerate it at themoviedb.org (Settings, API) if it leaks.
window.CINETRACK_CONFIG = {
  tmdbToken: "eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiI3MDJlNzk5MDJlZWU3ZDZkZTIyYTNjOGUyMGUyYzE4ZSIsIm5iZiI6MTc5Nzg0NDcyNi4zMDksInN1YiI6IjZiMjhlZWY2MGM5OGNlYmU3Mjc0OWNlNCIsInNjb3BlcyI6WyJhcGlfcmVhZCJdLCJ2ZXJzaW9uIjoxfQ.2M7yub7CkGZA4ZzpSEbiCkDE08jpK2ECVqITO31APAs",
  region: "EG",          // country for release dates, cinemas and streaming availability
  language: "en-US",     // "ar-EG" shows Arabic titles and overviews where TMDB has them
  omdbKey: "",           // optional: an OMDb key (omdbapi.com) adds IMDb scores to title pages

  // Accounts. Fill both from your Firebase project (Project settings, Your apps, Web app) and
  // everyone has to sign in, and their data is kept in their own account. Leave them empty and
  // CineTrack keeps data in the browser instead. These values are public by design; access is
  // controlled by the rules in firestore.rules.
  firebase: {
    apiKey: "",
    projectId: ""
  }
};
