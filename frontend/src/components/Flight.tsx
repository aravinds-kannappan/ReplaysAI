import Arena from "./Arena";
import { useEffect, useRef } from "react";
import "./Flight.css";

// The ball doubles as a reading position indicator. A parabolic flight uses
// the available width while the ball, rim and laces keep their proportions.
export default function Flight({ sport }: { sport: string }) {
  const ref = useRef<SVGSVGElement>(null);
  const football = sport === "NFL";
  useEffect(() => {
    const svg = ref.current!;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    const draw = () => {
      frame = 0;
      const page = document.documentElement.scrollHeight - innerHeight;
      const distance = svg.closest(".match-hero,.player-lab")
        ? Math.min(page, svg.getBoundingClientRect().top + scrollY - 90) : page;
      const progress = motion.matches || distance <= 0 ? 0 : Math.min(1, Math.max(0, scrollY / distance));
      const width = svg.clientWidth;
      const end = width - 34;
      const t = Math.min(1, progress / (football ? 1 : 0.93));
      const x = 26 + (end - 26) * t;
      const y = 44 - 104 * t * (1 - t) - (football ? 6 : 10) * t + Math.max(0, progress - 0.93) * (football ? 0 : 170);
      const angle = football ? -30 + t * 48 : t * 520;
      svg.querySelector(".flight-ball")!.setAttribute("transform", `translate(${x} ${y}) rotate(${angle}) scale(1.15)`);
      svg.querySelector(".flight-end")!.setAttribute("transform", `translate(${end} 0)`);
      svg.querySelector(".flight-path")!.setAttribute("d", `M26 44 Q${(end + 26) / 2} ${football ? -11 : -13} ${end} ${football ? 38 : 34}`);
      svg.querySelector(".flight-fill")!.setAttribute("width", String(x));
    };
    const update = () => { if (!frame) frame = requestAnimationFrame(draw); };
    const observer = new ResizeObserver(update);
    observer.observe(document.body);
    observer.observe(svg);
    motion.addEventListener("change", update);
    window.addEventListener("scroll", update, { passive: true });
    draw();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      motion.removeEventListener("change", update);
      window.removeEventListener("scroll", update);
    };
  }, [football]);
  return (
    <div className="flight-strip" aria-hidden="true">
      <Arena football={football} />
      <svg ref={ref} className="flight" aria-hidden="true">
      <path className="flight-path" stroke="currentColor" strokeDasharray="4 6" opacity=".9" fill="none" />
      <rect className="flight-fill" y="62" height="2" fill="currentColor" />
      <g className="flight-end" fill="none" strokeWidth="2">
        {football ? <path d="M-20 10V44H20V10M0 44V61" stroke="#ffe199" /> :
          <><path d="M21 5V41M17 33H22" stroke="#edf5ff" strokeWidth="3"/>
          <path d="M-16 34L-9 55H9L16 34M-13 42L6 55M13 42L-6 55M-9 35L10 50M9 35L-10 50" stroke="#bccae0" strokeWidth="1"/>
          <path d="M-17 33H18" stroke="#ff814a" strokeWidth="4"/></>}
      </g>
      <g className="flight-ball">
        {football ? <>
          <path d="M-19 0Q0 -21 19 0Q0 21 -19 0" stroke="#ffc092" fill="#a44624"/>
          <path d="M-12 -5Q-9 0 -12 5M12 -5Q9 0 12 5" strokeWidth="2.5" stroke="white" fill="none"/>
          <path d="M-7 -2H7M-4 -4V0M0 -4V0M4 -4V0" strokeWidth="1.4" stroke="white"/>
        </> : <>
          <circle r="12" fill="#ff8c41" stroke="#ffc47d" />
          <path d="M0 -12V12M-12 0H12M-9 -8Q0 0 -9 8M9 -8Q0 0 9 8" fill="none" stroke="#442213" strokeWidth="1.5"/>
        </>}
      </g>
      </svg>
    </div>
  );
}
