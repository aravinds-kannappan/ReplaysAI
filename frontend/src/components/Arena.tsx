// A shared stadium backdrop for the scroll indicator and league picker.
export default function Arena({ football }: { football: boolean }) {
  return (
    <svg className="arena" viewBox="0 0 1000 96" preserveAspectRatio="none" aria-hidden="true">
      <g fill="currentColor">
        {[0, 1, 2, 3].map((row) =>
          <path key={row} d={`M0 ${6 + row * 9} Q500 ${28 + row * 5} 1000 ${6 + row * 9}`}
            stroke="currentColor" strokeWidth={row === 3 ? 1 : 3} strokeDasharray={["2 5 1 6 3 2","1 4 2 6","2 2 1 6 2 8","none"][row]}
            fill="none" opacity={.09 + row * .045} />)}
        {[70, 850].map((x) => <g key={x} transform={`translate(${x} 0)`}>
          <path d="M0 4H80L162 75H-70Z" opacity=".04" />
          <path d="M0 5H80" stroke="#e4f8ff" strokeWidth="4" strokeDasharray="5 2" opacity=".72" />
        </g>)}
        <path d="M0 45H1000V96H0Z" opacity=".08"/>
      </g>
      <g stroke="currentColor" strokeWidth="1" fill="none" opacity=".38">
        <path d="M0 45H1000M0 92H1000" />
        {football ? <>
          {Array.from({ length: 11 }, (_, n) => {
            const x = 130 + n * 74;
            return <path key={n} d={`M${x} 45L${(n - 5) * 108 + 500} 92`} />;
          })}
          <path d="M0 60H1000 M0 77H1000" strokeDasharray="1 8" strokeWidth="4" />
          {[10,20,30,40,50,40,30,20,10].map((label, i) =>
            <text key={i} x={500 + (i - 4) * 91} y="72" fill="currentColor" stroke="none" textAnchor="middle" fontSize="10" fontWeight="800">{label}</text>)}
        </> : <>
          <path d="M500 45V92M78 45L-26 92M922 45L1026 92" />
          <ellipse cx="500" cy="68" rx="65" ry="13"/>
          {[0,1].map((n) => <g key={n} transform={n ? "translate(1000) scale(-1 1)" : ""}>
            <path d="M74 47H196C392 47 418 90 156 90H-22M44 60H192L172 76H10"/>
            <ellipse cx="182" cy="68" rx="38" ry="8"/>
          </g>)}
        </>}
      </g>
    </svg>
  );
}
