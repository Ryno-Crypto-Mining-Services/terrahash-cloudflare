(function () {
  document.querySelectorAll("[data-beta-form]").forEach(function (form) {
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      const status = form.querySelector("[data-beta-status]");
      if (status) {
        status.textContent =
          "This page does not send mail yet. No backend is wired. Nothing was stored.";
      }
    });
  });
})();
