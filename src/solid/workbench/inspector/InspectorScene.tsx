import { createUniqueId } from "solid-js"

export function InspectorScene() {
  const grove = createUniqueId()
  const trees = "#" + grove
  return <svg class="inspector-hills" aria-hidden="true" viewBox="0 0 270 116" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle cx="154" cy="34" r="13.8" fill="var(--inspector-sun)"/>
    <path d="M51 93L83 72L92 70L103 59L108 61L114 57L124 47L129 49L138 45L145 51L152 52L161 61L184 58L191 51L198 49L207 40L213 42L232 36L267 61L279 93Z" fill="currentColor" opacity=".095"/>
    <path d="M47 99L99 83L117 76L129 68L141 64L147 62L156 52L161 54L170 47L175 46L183 41L192 47L195 45L212 55L251 62L272 68V99Z" fill="currentColor" opacity=".13"/>
    <path d="M140 89L181 63L187 61L192 56L197 55L206 47L210 47L219 38L224 36L231 25L238 27L244 25L253 32L263 30L274 39V90Z" fill="currentColor" opacity=".23"/>
    <path d="M149 85L175 72L188 67L202 61L211 57L217 54L224 52L238 44L245 44L258 34L268 36L276 32V85Z" fill="currentColor" opacity=".28"/>
    <path d="M17 104L73 96L97 87L106 82L119 79L128 73L139 71L144 71L153 67L159 68L174 62L180 61L185 58L191 58L201 54L210 54L224 61L242 64L267 77L275 103Z" fill="currentColor" opacity=".21"/>
    <path d="M142 77H202M178 80H236M151 81H174M140 69H161M205 50H254M112 58H149M127 54H158M97 62H122" stroke="var(--inspector-mist)" stroke-width="2.6" opacity=".3" stroke-linecap="round"/>
    <path d="M55 98L89 90L105 89L128 81L139 80L151 75L162 75L185 81L210 93L271 103V112H29Z" fill="currentColor" opacity=".21"/>
    <path d="M155 104L192 88L217 76L228 74L246 65L252 65L257 61L270 57V110Z" fill="currentColor" opacity=".46"/>
    <path d="M90 102L127 94L159 91L179 83L192 81L206 78L215 79L270 91V108H90Z" fill="currentColor" opacity=".35"/>
    <path d="M129 114L156 103L177 101L200 95L222 88L249 83L270 76V116Z" fill="currentColor" opacity=".55"/>
    <path d="M104 38.8Q108 37.6 111 40Q112 36.6 116.5 35.7M120 32Q122.6 31.5 124.4 33Q125.7 30.8 128.4 30.4M99.8 49Q102.2 48.3 104 49.9Q105.5 47.5 108 47.2" stroke="currentColor" stroke-width="1.15" stroke-linecap="round" opacity=".8"/>
    <defs>
      <path id={grove} fill="currentColor" d="M0 0l1.6-5H1l1-3h-.6L3-16l1.6 8H4l1 3h-.6L6 0Zm4-1 2-7h-.7l1.3-5h-.8L8-24l2.2 11h-.8l1.3 5H10l2 7Zm6 1 2-6h-.8l1.2-4h-.7L14-20l2.3 10h-.7l1.2 4H16l2 6Zm6-3 1.3-4h-.6l1.2-4h-.7L19-18l1.8 7h-.7l1.2 4h-.6L22-3Zm4 0 2-9h-.8l1.4-5h-.8L24-29l2.2 12h-.8l1.4 5H26l2 9Z" />
    </defs>
    <g opacity=".5">
      <use href={trees} transform="translate(145 100) scale(.66 .44)" />
      <use href={trees} transform="translate(161 95) scale(.66 .5)" />
      <use href={trees} transform="translate(178 90) scale(.8 .52)" />
      <use href={trees} transform="translate(195 91) scale(.9 .86)" />
      <use href={trees} transform="translate(214 84) scale(.87 .85)" />
      <use href={trees} transform="translate(236 74)" />
      <use href={trees} transform="translate(253 68) scale(.9 1.1)" />
    </g>
    <g opacity=".87">
      <use href={trees} transform="translate(195 100) scale(.75 .7)" />
      <use href={trees} transform="translate(207 99) scale(.96 .94)" />
      <use href={trees} transform="translate(226 90) scale(.86 .92)" />
      <use href={trees} transform="translate(246 88) scale(.96 1.2)" />
      <use href={trees} transform="translate(258 83) scale(.8 1.15)" />
    </g>
  </svg>
}
