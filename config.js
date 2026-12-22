// CineTrack settings. The TMDB "API Read Access Token" (v4) works for every call CineTrack makes.
// Anyone who opens the site can see this token, as with any site that calls TMDB from the browser;
// it only grants read access. Regenerate it at themoviedb.org (Settings, API) if it leaks.
window.CINETRACK_CONFIG = {
  tmdbToken: "eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiI3MDJlNzk5MDJlZWU3ZDZkZTIyYTNjOGUyMGUyYzE4ZSIsIm5iZiI6MTc5Nzg0NDcyNi4zMDksInN1YiI6IjZiMjhlZWY2MGM5OGNlYmU3Mjc0OWNlNCIsInNjb3BlcyI6WyJhcGlfcmVhZCJdLCJ2ZXJzaW9uIjoxfQ.2M7yub7CkGZA4ZzpSEbiCkDE08jpK2ECVqITO31APAs",
  region: "EG",          // country for release dates, cinemas and streaming availability
  language: "en-US",     // "ar-EG" shows Arabic titles and overviews where TMDB has them
  omdbKey: "",           // optional: an OMDb key (omdbapi.com) adds IMDb scores to title pages

  // Accounts. With a Supabase project here, everyone has to sign in and their data is kept in
  // their own account; leave both empty and CineTrack keeps data in the browser instead. The
  // publishable key is public by design: row-level security in supabase/schema.sql lets each
  // account read and write only its own row.
  supabase: {
    url: "https://isxokruxvrnfhavundpw.supabase.co",
    key: "sb_publishable_MvtkGRXrzMvvCzN2SFHq8A_2SnVwqN4"
  }
};
