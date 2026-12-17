import { MintwareMark } from '@/components/ui2/MintwareMark'

/** Kept for existing callers: the same square mark as MintwareMark. */
export function MineralMark({ size = 28 }: { size?: number }) {
  return <MintwareMark size={size} />
}
