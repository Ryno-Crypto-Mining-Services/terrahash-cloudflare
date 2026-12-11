(() => {
  const status = document.querySelector("[data-copy-status]");
  document.querySelectorAll("[data-copy]").forEach((button) => {
    button.addEventListener("click", async () => {
      const target = document.getElementById(button.dataset.copy);
      if (!target) return;
      try {
        if (!navigator.clipboard?.writeText)
          throw new Error("Clipboard unavailable");
        await navigator.clipboard.writeText(target.textContent);
        if (status)
          status.textContent =
            "Copied. Paste the exact text into your agent or terminal.";
      } catch {
        const range = document.createRange();
        range.selectNodeContents(target);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        target.closest("pre")?.focus();
        if (status)
          status.textContent =
            "Clipboard is unavailable. The text is selected. Use your device’s Copy command, or select and copy it manually.";
      }
    });
  });
})();
