// Self-test helper: node test/answer-helper.mjs <reportDir> [answer text]  -> lists questions, answers the first open one
import { readQuestions, answerQuestion, pendingAnswers } from '../lib/questions.mjs';
const [dir, text] = process.argv.slice(2);
const qs = readQuestions(dir);
console.log(`questions found: ${qs.length} open: ${qs.filter((q) => !q.answered).length}`);
const open = qs.find((q) => !q.answered);
if (text && open) { answerQuestion(dir, open.file, open.lineNo, text); console.log('answered:', open.q); }
console.log(`pending answers: ${pendingAnswers(dir).length}`);
