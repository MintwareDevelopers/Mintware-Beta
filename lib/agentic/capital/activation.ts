/** Activation receipts already recorded in config/deployments.json (including T44, 2026-12-14).
 * harvest requires activation, so these verified event blocks bound all harvests.
 * No RPC-discovered address becomes an admission. */
export const activationTransactions: Record<string, `0x${string}`> = {
  '0x582eb19e98e6efa732c1d8065984df5a8baf2ff6':
    '0xdbdaa0e7868f377a1f278e2833f27939d2a22e49a53d761b12c020222280e01b',
  '0xc8d6d490da6fa4451311464d154a32d876a3679b':
    '0x8d4e0dcf10e73b4d572586d5cb7aa8edc6afc229fd6b48f901acbb3a8800b2d9',
  '0xc5d44829a719fc4a87bd29a32839c4d92610d8d8':
    '0x5f458e00ac2632d9956a6d400e6a9736c3ca91e09e0f6428e570ea44e850c176',
  '0xf47c43ecb582cd05d5cdcec7f8949b2fc437198c':
    '0x53a70fbde21766043e2ee9920a1fa431723b17ba8c28dab32e6775ed9cde93c9',
}
