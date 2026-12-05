(function () {
  const list = document.querySelector("[data-refuse]");
  const note = document.querySelector("[data-refuse-note]");
  const stamp = document.querySelector("[data-refuse-stamp]");
  if (!list || !note) return;

  const line = "Autopilot does not do this. Advisory only. Private beta.";

  list.querySelectorAll("button").forEach(function (btn) {
    btn.addEventListener("click", function () {
      list.querySelectorAll("button").forEach(function (b) {
        b.setAttribute("aria-pressed", "false");
      });
      btn.setAttribute("aria-pressed", "true");
      note.textContent = line;
      if (stamp) stamp.textContent = "Boundary stamped: advisory, read-only.";
    });
    btn.addEventListener("keydown", function (e) {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      btn.click();
    });
  });
})();

(function () {
  const form = document.querySelector("[data-beta-form]");
  if (!form) return;
  form.addEventListener("submit", function (e) {
    e.preventDefault();
    const status = form.querySelector("[data-beta-status]");
    if (status) {
      status.textContent =
        "This page does not send mail yet. No backend is wired. Nothing was stored.";
    }
  });
})();
