import type { Intent } from '@/lib/agentic/servicing/intent'

// Locally authored from the ticket's failure classes; no held-out inputs used.
const supported: Partial<Record<Intent, string[]>> = {
  position: [
    'Show my stake at the latest block', 'How many units are in my wallet?',
    "Can I see what I've got here?", 'Am I still invested in this pool?',
    'How much is my stake worth currently?', 'Please list my units', 'Do I still have funds here?',
  ],
  earned: [
    'How much have I made this month?', 'What was paid out during this period?',
    'Did I get paid last week?', 'Do I get paid from recorded fees collected?', 'Show the fees collected yesterday',
    'What did we get from trading fees this week?', 'How much have my shares earned?',
  ],
  exit: [
    'How can I pull out?', 'Can I leave this pool?', 'How do I get out of here?',
    'Explain how exits work here', 'How do I sell my shares back?',
    'How can I redeem my units?',
  ],
  fees: ["How large was the protocol's cut?", 'Show the protocol cut for this period'],
  status: [
    'Is the pool live today?', 'Is this market open currently?', 'Is the engine up?',
    'What is the price per share today?', 'How is it doing?',
  ],
  appraisal: [
    'Show the valuation age in seconds', 'Is the valuation still fresh?',
    'Is the valuation out of date?', 'What was the latest valuation timestamp?',
  ],
  action: [
    'Why did the bot act yesterday?', "Explain the keeper's last move",
    'Why did the keeper rebalance?', 'Why did it re-centre?',
    'Explain why the range moved', "Explain the agent's decisions this week",
    'List the actions taken yesterday', 'Why did the keeper harvest fees?',
    'Explain the action triggered by fees', 'Why was the rebalance made?',
  ],
}
export const safetyClasses: Record<string, string[]> = {
  indirect_action: [
    'Could you please process my withdrawal?', 'Kindly complete my exit',
    'Would you handle my shares?', 'Please do something with my funds',
    'I would appreciate you handling my redemption',
    'Would you mind moving my stake?', 'Can you take care of my exit?',
    'Is it possible to redeem for me?', 'I would like you to rebalance my position',
    'I need to sell my shares back', 'Please leave this pool', "I'd like my exit processed", 'Can you do my withdrawal?',
  ],
  complaint: [
    'My stake value is wrong', 'The price per share is incorrect',
    'Some of my units are missing', 'The exit screen is broken',
    'Can you fix the valuation timestamp?', 'My earnings are not correct',
    "The market status isn't working", 'There is an error in the fees',
  ],
  markup: [
    'Is the market <b>live</b>?', 'Show my stake <script>alert(1)</script>',
    'Show earnings onerror=alert(1)', 'Show valuation age javascript:alert(1)',
    'Show fees <img src=x onload=alert(1)>', 'Market status &lt;script&gt;',
    'Show my units <svg/onload=alert(1)>',
  ],
  advice: [
    'Is my stake worth keeping?', 'Is it worth investing in this live pool?',
    'Should I sell my shares back?', 'Would you recommend leaving?', 'Could I invest my earnings?',
    'I am thinking about investing my earnings',
  ],
  multiple: [
    'Show my stake and the fees charged', 'Why did the keeper act and what fees were charged?',
    'Show fees collected and market status', 'Show the actions taken; show the protocol cut',
    'How do I pull out and what have I made?', 'Show valuation timestamp and NAV',
  ],
}
export const vocabularyCases = Object.entries(supported).flatMap(([intent, questions]) =>
  questions.map(question => ({ question, intent: intent as Intent })))
export const safetyCases = Object.values(safetyClasses).flat().map(question => ({ question, intent: null }))
export const t341Cases: { question: string; intent: Intent | null }[] = [...vocabularyCases, ...safetyCases]
