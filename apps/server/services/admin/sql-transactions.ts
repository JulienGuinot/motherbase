/** The words that open or end a transaction when a statement starts with them. */
const TRANSACTION_WORDS = new Set(['BEGIN', 'COMMIT', 'END', 'ROLLBACK', 'ABORT']);
const HEAD_WORDS = 5;
/** Longer than any keyword looked for here; the rest of an identifier is not kept. */
const MAX_WORD = 16;

const LF = 0x0a;
const QUOTE = 0x27;
const DOUBLE_QUOTE = 0x22;
const DOLLAR = 0x24;
const DASH = 0x2d;
const SLASH = 0x2f;
const STAR = 0x2a;
const SEMICOLON = 0x3b;
const BACKSLASH = 0x5c;
const COPY_END = Buffer.from('\n\\.');

type State = 'code' | 'line' | 'block' | 'string' | 'identifier' | 'tag' | 'dollar' | 'copy';

const isWordByte = (byte: number) =>
  (byte >= 0x61 && byte <= 0x7a) || (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x30 && byte <= 0x39) || byte === 0x5f || byte >= 0x80;

/**
 * Finds the transaction statements of a SQL script fed to it in pieces.
 *
 * A pattern cannot: `COMMIT;` is also a line of a plpgsql procedure, a value in
 * COPY data, or the second statement of a line. So this follows the few parts of
 * the syntax that can hide one, as psql does to split a script into statements.
 */
export class TransactionScanner {
  found = false;

  private state: State = 'code';
  private previous = LF;
  private word = '';
  private inWord = false;
  /** The first words of the statement being read. */
  private head: string[] = [];
  private lastWord = '';
  private escapes = false;
  private escaped = false;
  private depth = 0;
  /** Open BEGIN ATOMIC and CASE blocks: their semicolons do not end the statement. */
  private bodies = 0;
  private tag = '';
  private matched = 0;

  feed(chunk: Buffer): void {
    for (let i = 0; i < chunk.length && !this.found; i++) {
      // Table data is most of a dump: jump from line to line.
      if (this.state === 'copy' && this.matched === 0) {
        i = chunk.indexOf(LF, i);
        if (i === -1) break;
      }
      this.read(chunk[i]);
      this.previous = chunk[i];
    }
  }

  private read(byte: number): void {
    switch (this.state) {
      case 'code':
        return this.readCode(byte);
      case 'line':
        if (byte === LF) this.state = 'code';
        return;
      case 'block':
        // Comments nest. A byte cannot both close one and open the next.
        if (this.previous === STAR && byte === SLASH) this.depth--;
        else if (this.previous === SLASH && byte === STAR) this.depth++;
        else return;
        if (this.depth === 0) this.state = 'code';
        this.skipPair = true;
        return;
      case 'string':
        if (this.escaped) this.escaped = false;
        else if (this.escapes && byte === BACKSLASH) this.escaped = true;
        // A doubled quote closes the string and opens it again.
        else if (byte === QUOTE) this.state = 'code';
        return;
      case 'identifier':
        if (byte === DOUBLE_QUOTE) this.state = 'code';
        return;
      case 'tag':
        if (byte === DOLLAR) {
          this.tag += '$';
          this.matched = 0;
          this.state = 'dollar';
        } else if (isWordByte(byte)) {
          this.tag += String.fromCharCode(byte);
        } else {
          this.state = 'code';
          this.readCode(byte);
        }
        return;
      case 'dollar':
        if (byte === this.tag.charCodeAt(this.matched)) this.matched++;
        else this.matched = byte === DOLLAR ? 1 : 0;
        if (this.matched === this.tag.length) this.state = 'code';
        return;
      case 'copy':
        if (byte === COPY_END[this.matched]) this.matched++;
        else this.matched = byte === LF ? 1 : 0;
        if (this.matched === COPY_END.length) this.state = 'line';
    }
  }

  /** Set when the previous byte already belonged to a comment mark. */
  private skipPair = false;

  private readCode(byte: number): void {
    const previous = this.skipPair ? 0 : this.previous;
    this.skipPair = false;
    if (isWordByte(byte) || (this.inWord && byte === DOLLAR)) {
      if (this.word.length < MAX_WORD) this.word += String.fromCharCode(byte);
      this.inWord = true;
      return;
    }
    const prefix = this.inWord ? this.word.toUpperCase() : '';
    this.endWord();
    if (byte === QUOTE) {
      // Reopened by a doubled quote, a string keeps its kind.
      if (previous !== QUOTE) this.escapes = prefix === 'E';
      this.state = 'string';
    } else if (byte === DOUBLE_QUOTE) {
      this.state = 'identifier';
      if (this.head.length < HEAD_WORDS) this.head.push('"');
    } else if (byte === DOLLAR) {
      this.tag = '$';
      this.state = 'tag';
    } else if (byte === DASH && previous === DASH) {
      this.state = 'line';
    } else if (byte === STAR && previous === SLASH) {
      this.depth = 1;
      this.skipPair = true;
      this.state = 'block';
    } else if (byte === BACKSLASH) {
      this.state = 'line'; // A psql command, up to the end of its line.
    } else if (byte === SEMICOLON && this.bodies === 0) {
      this.endStatement();
    }
  }

  private endWord(): void {
    if (!this.inWord) return;
    const word = this.word.toUpperCase();
    this.word = '';
    this.inWord = false;
    this.lastWord = word;
    if (this.head.length < HEAD_WORDS) this.head.push(word);
    if (!this.definesRoutine()) return;
    if (word === 'BEGIN' || (word === 'CASE' && this.bodies)) this.bodies++;
    else if (word === 'END' && this.bodies) this.bodies--;
  }

  private definesRoutine(): boolean {
    const [first, second, , fourth] = this.head;
    const kind = second === 'OR' ? fourth : second;
    return first === 'CREATE' && (kind === 'FUNCTION' || kind === 'PROCEDURE');
  }

  private endStatement(): void {
    const [first, second, third] = this.head;
    // ROLLBACK [WORK] TO goes back to a savepoint of the script's own.
    const toSavepoint = first === 'ROLLBACK' && (second === 'TO' || third === 'TO');
    this.found =
      (TRANSACTION_WORDS.has(first) && !toSavepoint) ||
      ((first === 'START' || first === 'PREPARE') && second === 'TRANSACTION');
    if (first === 'COPY' && this.lastWord === 'STDIN') {
      this.state = 'copy';
      this.matched = 0;
    }
    this.head = [];
    this.lastWord = '';
  }

  /** True once the whole script was fed, if any was found. The last statement may lack its semicolon. */
  end(): boolean {
    if ((this.state === 'code' || this.state === 'line') && !this.found) {
      this.endWord();
      this.endStatement();
    }
    return this.found;
  }
}
