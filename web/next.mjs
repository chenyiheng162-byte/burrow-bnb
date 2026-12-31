// What the page says after an answer, and which question it puts into the boxes next.
// `asked` and `now` are [tool, argument] as they were on Send and as they are when the answer arrives.
export function followUp({ name, refused, text, asked, now }) {
  const [tail, select] = refused ? ['what it knows about you.', 'me']
    : name === 'quote' ? ['its lowest price, which the owner did not open.', 'lowest']
      : name !== 'who_am_i' ? []
        : [/still opening/.test(text) ? 'a BNB Chain wallet. The way out to BNB Chain is still opening, so that one takes longer.' : 'a BNB Chain wallet.', 'wallet'];
  // The next question is only suggested into boxes the visitor has not touched while waiting.
  const then = asked[0] === now[0] && asked[1] === now[1] ? select : undefined;
  const gate = refused ? ' The question went through the mixnet and stopped at the gate.' : '';
  return { note: then ? `${gate} Next, already selected: ${tail}` : gate, then };
}
