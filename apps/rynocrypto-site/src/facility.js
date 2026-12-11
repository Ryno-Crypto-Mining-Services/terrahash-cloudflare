(() => {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const videos = [...document.querySelectorAll("[data-ambient]")];
  const visible = new WeakSet();
  function holdEnding(video) {
    if (video.dataset.holding === "1") return;
    video.dataset.holding = "1";
    video.loop = false;
    video.addEventListener("ended", () => {
      const holdFrom = Number(video.dataset.holdFrom);
      if (!Number.isFinite(holdFrom)) return;
      video.currentTime = holdFrom;
      video.play().catch(() => video.classList.remove("is-playing"));
    });
  }
  function run(video) {
    if (reduced.matches || document.hidden || !visible.has(video)) {
      video.pause();
      return;
    }
    if (!video.getAttribute("src")) {
      const phone = matchMedia("(max-width:700px)").matches;
      const mp4 =
        phone && video.dataset.mobile
          ? video.dataset.mobile
          : video.dataset.desktop;
      video.src =
        !video.canPlayType("video/mp4") && video.dataset.webm
          ? video.dataset.webm
          : mp4;
      if (video.dataset.holdFrom) holdEnding(video);
    }
    video
      .play()
      .then(() => video.classList.add("is-playing"))
      .catch(() => video.classList.remove("is-playing"));
  }
  const observer = new IntersectionObserver(
    (entries) =>
      entries.forEach((entry) => {
        if (entry.isIntersecting) visible.add(entry.target);
        else visible.delete(entry.target);
        run(entry.target);
      }),
    { threshold: 0.08 },
  );
  videos.forEach((video) => observer.observe(video));
  document.addEventListener("visibilitychange", () => videos.forEach(run));
  reduced.addEventListener("change", () => {
    videos.forEach((video) => {
      if (reduced.matches) {
        video.pause();
        video.removeAttribute("src");
        video.load();
        video.classList.remove("is-playing");
      } else run(video);
    });
    update();
  });
  const comparison = document.querySelector("[data-comparison]");
  const range = document.querySelector("#facility-state");
  const status = document.querySelector("[data-comparison-status]");
  const act = document.querySelector(".transformation");
  let manual = false;
  function paint(percent) {
    if (!comparison || !range) return;
    const value = Math.round(Math.max(0, Math.min(100, percent)));
    comparison.style.setProperty("--reveal", value + "%");
    comparison.style.setProperty(
      "--sweep-x",
      comparison.clientWidth * (1 - value / 100) + "px",
    );
    comparison.dataset.scVerifyState = `after:${value};boundary:${Math.round(comparison.clientWidth * (1 - value / 100))}`;
    const labels = comparison.querySelectorAll(".pair-labels span");
    if (labels[0]) labels[0].style.opacity = value >= 98 ? "0" : "1";
    if (labels[1]) labels[1].style.opacity = value <= 2 ? "0" : "1";
    range.value = String(value);
    const label =
      value <= 2
        ? "Before coordination"
        : value >= 98
          ? "With Autopilot"
          : "Between the two halls";
    range.setAttribute("aria-valuetext", label);
    if (status) status.textContent = label;
  }
  range?.addEventListener("input", () => {
    manual = true;
    paint(Number(range.value));
  });
  range?.addEventListener("focus", () => {
    manual = true;
  });
  const drawing = document.querySelector(".connection-drawing");
  const flowButton = document.querySelector("[data-flow-pause]");
  flowButton?.addEventListener("click", () => {
    const svg = drawing.querySelector("svg");
    const stopped = flowButton.getAttribute("aria-pressed") !== "true";
    flowButton.setAttribute("aria-pressed", String(stopped));
    flowButton.textContent = stopped ? "Play diagram" : "Pause diagram";
    drawing.classList.toggle("diagram-paused", stopped);
    if (stopped) svg.pauseAnimations();
    else svg.unpauseAnimations();
  });
  if (drawing)
    new IntersectionObserver((entries) =>
      entries.forEach((entry) => {
        drawing.classList.toggle("is-visible", entry.isIntersecting);
      }),
    ).observe(drawing);
  let scheduled = false;
  function update() {
    scheduled = false;
    if (act && !manual && !reduced.matches) {
      const rect = act.getBoundingClientRect();
      if (innerWidth > 700)
        paint((-rect.top / Math.max(1, act.offsetHeight - innerHeight)) * 100);
      else
        paint(((innerHeight - rect.top) / (innerHeight + rect.height)) * 100);
    }
    if (drawing && !reduced.matches) {
      const r = drawing.getBoundingClientRect();
      const progress = Math.max(
        0,
        Math.min(1, (innerHeight - r.top) / (innerHeight * 0.7)),
      );
      drawing.style.setProperty("--trace", String(1 - progress));
    }
  }
  addEventListener(
    "scroll",
    () => {
      if (!scheduled) {
        scheduled = true;
        requestAnimationFrame(update);
      }
    },
    { passive: true },
  );
  addEventListener("resize", update);
  paint(reduced.matches ? 50 : 0);
  update();
})();
