// Dark by default; light is opt-in and remembered per browser. The choice
// lives on <html data-theme>, which index.css keys its colour tokens off.

const KEY = "codevolley.theme";

export function applyStoredTheme(): void {
  let theme = "dark";
  try {
    if (localStorage.getItem(KEY) === "light") theme = "light";
  } catch {
    // storage unavailable — stay dark
  }
  document.documentElement.dataset.theme = theme;
}

export function toggleTheme(): void {
  const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // preference just won't persist
  }
}
