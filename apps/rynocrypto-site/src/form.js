(() => {
  const form = document.querySelector("[data-beta-form]");
  if (!form) return;
  const status = form.querySelector("[data-beta-status]");
  const submit = form.querySelector("[data-beta-submit]");
  const mode = document.querySelector("#beta-mode");
  let enabled = false;
  let pending = false;
  function fieldErrors(errors = {}) {
    form
      .querySelectorAll("[aria-invalid]")
      .forEach((el) => el.removeAttribute("aria-invalid"));
    form.querySelectorAll(".field-error").forEach((el) => {
      el.textContent = "";
    });
    let first;
    for (const [key, message] of Object.entries(errors)) {
      const field = form.elements.namedItem(key);
      const error = document.getElementById(key + "-error");
      if (field && error) {
        field.setAttribute("aria-invalid", "true");
        error.textContent = String(message);
        first ??= field;
      }
    }
    return first;
  }
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (pending) return;
    if (!enabled) {
      status.textContent =
        "Submissions are disabled. Nothing was stored or sent.";
      return;
    }
    if (!form.reportValidity()) return;
    fieldErrors();
    pending = true;
    submit.setAttribute("aria-disabled", "true");
    submit.textContent = "Validating…";
    status.textContent =
      "Checking the application fields. This development check does not save data.";
    try {
      const body = new URLSearchParams();
      for (const [key, value] of new FormData(form))
        if (typeof value === "string") body.append(key, value);
      // Synthetic presence token only for explicitly enabled local validation.
      // No Turnstile request is made and this must never be accepted as production verification.
      body.set("cf-turnstile-response", "development-validation-only");
      const response = await fetch("/beta/submit", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
        credentials: "same-origin",
        signal: AbortSignal.timeout(12000),
      });
      const result = await response.json();
      if (!response.ok) {
        const first = fieldErrors(result.errors || result.fieldErrors || {});
        status.textContent =
          result.message ||
          "The request could not be accepted. Nothing was stored.";
        first?.focus();
      } else if (result.ok && result.persistent === false) {
        status.textContent =
          "Development validation only. Nothing was stored or sent.";
      } else {
        // No live persistence mode is implemented or approved.
        status.textContent =
          "No confirmed storage receipt was received. Do not assume an application was saved.";
      }
    } catch {
      status.textContent =
        "The validation request could not finish. Your fields remain here; nothing is confirmed saved.";
    } finally {
      pending = false;
      submit.setAttribute("aria-disabled", String(!enabled));
      submit.textContent = enabled
        ? "Validate locally (not saved)"
        : "Submission disabled";
    }
  });
  // Native form controls handle Enter and IME composition. No custom key handler.
  fetch("/beta/config", { credentials: "same-origin", cache: "no-store" })
    .then((response) => {
      if (!response.ok) throw new Error("Config unavailable");
      return response.json();
    })
    .then((config) => {
      // Browser AND Worker both require loopback. No production success mode.
      const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(
        location.hostname,
      );
      enabled =
        loopback &&
        config.enabled === true &&
        config.development === true &&
        config.persistent === false;
      if (enabled) {
        mode.textContent =
          "Development validation only. This form does not store or send an application.";
        submit.disabled = false;
        submit.textContent = "Validate locally (not saved)";
        submit.setAttribute("aria-disabled", "false");
      }
    })
    .catch(() => {
      status.textContent =
        "Submissions remain disabled. Nothing was stored or sent.";
    });
})();
