(() => {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const videos = [...document.querySelectorAll("[data-ambient]")];
  const visible = new WeakSet();
  const modern = document.querySelector(".hero-modern");
  function revealModern() {
    if (modern && !reduced.matches) modern.classList.add("is-emerging");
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
    }
    video
      .play()
      .then(() => {
        video.classList.add("is-playing");
        if (video.classList.contains("hero-dark") && !video.dataset.bound) {
          video.dataset.bound = "1";
          const onTime = () => {
            if (video.currentTime > 2.2 && modern && modern.readyState >= 2) {
              revealModern();
              video.removeEventListener("timeupdate", onTime);
            }
          };
          video.addEventListener("timeupdate", onTime);
        }
      })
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
  const status = document.querySelector("[data-comparison-status]");
  const act = document.querySelector(".transformation");
  function paint(percent) {
    if (!comparison) return;
    const value = Math.round(Math.max(0, Math.min(100, percent)));
    comparison.style.setProperty("--reveal", value + "%");
    comparison.dataset.scVerifyState = `after:${value}`;
    const labels = comparison.querySelectorAll(".pair-labels span");
    if (labels[0]) labels[0].style.opacity = value >= 98 ? "0" : "1";
    if (labels[1]) labels[1].style.opacity = value <= 2 ? "0" : "1";
    const label =
      value <= 2
        ? "Before coordination"
        : value >= 98
          ? "With Autopilot"
          : "Between the two halls";
    if (status) status.textContent = label;
  }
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
    if (act && !reduced.matches) {
      const y = window.scrollY;
      const top = act.offsetTop;
      const distance = Math.max(1, act.offsetHeight - innerHeight);
      paint(((y - top) / distance) * 100);
    } else if (reduced.matches) {
      paint(100);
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
  addEventListener("scroll", update, { passive: true });
  addEventListener("resize", update);
  paint(reduced.matches ? 50 : 0);
  update();
})();
