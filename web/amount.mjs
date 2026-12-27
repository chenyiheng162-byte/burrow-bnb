// Keep positive balances below the display precision distinct from zero.
export const amount = (s) => {
  const n = Number(s);
  return n > 0 && n < 0.0001 ? 'less than 0.0001' : n.toLocaleString('en-US', { maximumFractionDigits: 4 });
};
