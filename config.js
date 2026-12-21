// CineTrack settings. The TMDB "API Read Access Token" (v4) works for every call CineTrack makes.
// Anyone who opens the site can see this token, as with any site that calls TMDB from the browser;
// it only grants read access. Regenerate it at themoviedb.org (Settings, API) if it leaks.
window.CINETRACK_CONFIG = {
  tmdbToken: "",
  region: "EG",          // country for release dates, cinemas and streaming availability
  language: "en-US",     // "ar-EG" shows Arabic titles and overviews where TMDB has them
  omdbKey: ""            // optional: an OMDb key (omdbapi.com) adds IMDb scores to title pages
};
