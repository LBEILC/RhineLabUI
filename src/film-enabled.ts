// A URL-local experiment. Never persist this in user or wallpaper settings.
export const filmEnabled =
  typeof location !== "undefined" &&
  import.meta.env?.MODE !== "wallpaper" &&
  new URLSearchParams(location.search).get("film") === "1";
