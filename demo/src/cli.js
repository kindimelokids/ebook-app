// npm run book -- "<topic>" <24|60|120>
import { checkOrder, fillOrder } from './order.js';

try {
  const order = checkOrder({ topic: process.argv[2], pages: Number(process.argv[3]) });
  const { pdf, record } = await fillOrder(order, { id: `book-${order.pages}-${Date.now()}`, progress: (text) => console.log(text) });
  console.log(`${record.check.message}\n${record.seconds} s, ${record.tokens.input} tokens in, ${record.tokens.output} out, ${record.costUsd === null ? 'cost unknown (no price set)' : `$${record.costUsd}`}\n${pdf}`);
  if (!record.check.ok) process.exitCode = 2;
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
