// Keep the previous web rendering available without changing saved settings.
export const filmEnabled =
  typeof location !== "undefined" &&
  import.meta.env?.MODE !== "wallpaper" &&
  new URLSearchParams(location.search).get("film") !== "0";
