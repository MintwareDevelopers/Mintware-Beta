// MintwareMark — the small square mark: the "m" from the lettered logo.
//   'tile' / 'periwinkle' → white m on the brand blue tile (default)
//   'inverse'             → a white m with no tile (on blue surfaces)
const M = 'M158.36,97.28h-29.82c-.1-1.89-.27-3.65-.28-5.4-.04-15.5.14-31-.11-46.49-.2-12.49-9.81-20.43-21.47-18.2-7.66,1.46-12.28,6.84-12.31,14.66-.06,16.33,0,32.66.02,48.99,0,1.98,0,3.95,0,6.3h-30.85c0-1.92,0-3.84,0-5.76-.01-15.5.07-31-.07-46.49-.08-9.27-4.87-15.65-12.67-17.51-10.88-2.59-19.45,3.96-19.54,15.12-.12,16.33-.07,32.66-.12,48.99,0,1.8-.15,3.59-.24,5.69H.67c-.1-1.7-.29-3.45-.3-5.2C.26,63.64.25,35.31,0,6.98-.03,2.99.81,1.35,5.17,1.54c7.98.34,15.98.1,24.62.1.22,3.03.42,5.88.65,8.97,16.27-16.14,45.06-13.25,58.53,4.88,2.82-2.57,5.54-5.25,8.48-7.67,15.33-12.58,49.61-12.29,58.82,18.14,1.1,3.63,1.45,7.51,1.85,11.31.32,2.97.23,5.99.24,8.99.02,16.81,0,33.63,0,51.02Z'
type Tone = 'tile' | 'periwinkle' | 'inverse'

export function MintwareMark({ size = 22, tone = 'tile', className = '', title = 'Mintware' }: { size?: number; tone?: Tone; className?: string; title?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" role="img" aria-label={title} className={`shrink-0 ${className}`}>
      {tone !== 'inverse' && <rect width="100" height="100" rx="26" fill="#2746FF" />}
      <path d={M} transform="translate(20 31.5) scale(.379)" fill="#fff" />
    </svg>
  )
}
