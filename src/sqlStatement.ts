type Statement = { from: number; to: number };

function endOfBlockComment(sql: string, from: number) {
  let depth = 1;
  for (let i = from; i < sql.length - 1; i++) {
    if (sql.startsWith("/*", i)) {
      depth++;
      i++;
    } else if (sql.startsWith("*/", i)) {
      if (--depth === 0) return i + 2;
      i++;
    }
  }
  return sql.length;
}

function endOfQuote(sql: string, from: number, quote: string, backslashEscapes: boolean) {
  for (let i = from; i < sql.length; i++) {
    if (backslashEscapes && sql[i] === "\\") {
      i++;
    } else if (sql[i] === quote) {
      if (sql[i + 1] !== quote) return i + 1;
      i++;
    }
  }
  return sql.length;
}

function endOfEscapeString(sql: string, from: number) {
  const continuation = /(?:[ \t\f\v]*(?:--[^\r\n]*)?[\r\n])+[ \t\f\v]*'/y;
  let end = endOfQuote(sql, from, "'", true);
  continuation.lastIndex = end;
  while (continuation.test(sql)) {
    end = endOfQuote(sql, continuation.lastIndex, "'", true);
    continuation.lastIndex = end;
  }
  return end;
}

export function* sqlTokens(sql: string) {
  const tokens = /[ \t\r\n\f\v]+|--[^\r\n]*|\/\*|\$(?:[a-zA-Z_\u0080-\uFFFF][\w\u0080-\uFFFF]*)?\$|[Ee]'|['"]|[a-zA-Z_\u0080-\uFFFF][\w$\u0080-\uFFFF]*|[\s\S]/y;
  while (tokens.lastIndex < sql.length) {
    const { 0: token, index } = tokens.exec(sql)!;
    if (token === "/*") tokens.lastIndex = endOfBlockComment(sql, tokens.lastIndex);
    if (token.startsWith("$") && token.length > 1) {
      const end = sql.indexOf(token, tokens.lastIndex);
      tokens.lastIndex = end === -1 ? sql.length : end + token.length;
    } else if (token === "E'" || token === "e'") {
      tokens.lastIndex = endOfEscapeString(sql, tokens.lastIndex);
    } else if (token === "'" || token === '"') {
      tokens.lastIndex = endOfQuote(sql, tokens.lastIndex, token, false);
    }

    yield { token, index, end: tokens.lastIndex };
  }
}

// Scan the document even when the editor's syntax tree is partial or the SQL is incomplete.
export function statementAtCursor(sql: string, cursor: number): Statement | undefined {

  const routine = /^CREATE (?:OR REPLACE )?(?:FUNCTION|PROCEDURE)$/;
  let previous: Statement | undefined;
  let from: number | undefined;
  let to = 0;
  let parentheses = 0;
  let atomicBlocks = 0;
  let previousToken = "";
  let header: string[] = [];
  let isRoutine = false;

  for (const { token, index, end } of sqlTokens(sql)) {
    if (token === "/*" || token.startsWith("--")) {
      if (from !== undefined) to = end;
      continue;
    }
    if (/^[ \t\r\n\f\v]/.test(token)) continue;

    if (token === ";" && parentheses === 0 && atomicBlocks === 0) {
      if (from !== undefined) {
        const statement = { from, to: end };
        if (cursor < statement.to) return statement;
        previous = statement;
      }
      from = undefined;
      header = [];
      isRoutine = false;
      previousToken = "";
      continue;
    }

    if (from === undefined) {
      // Whitespace and trailing comments on the same line belong to the preceding statement.
      if (cursor < index && previous && !/[\r\n]/.test(sql.slice(previous.to, cursor))) return previous;
      from = index;
    }

    const keyword = token.toUpperCase();
    if (!isRoutine && header.length < 4) {
      header.push(keyword);
      isRoutine = routine.test(header.join(" "));
    }
    if (token === "(") parentheses++;
    if (token === ")" && parentheses > 0) parentheses--;
    if (parentheses === 0 && isRoutine) {
      if (previousToken === "BEGIN" && keyword === "ATOMIC") atomicBlocks++;
      // An outer END starts a new item in the body. A CASE expression ends within an item.
      if (atomicBlocks > 0 && keyword === "END" && (previousToken === ";" || previousToken === "ATOMIC")) atomicBlocks--;
    }
    previousToken = keyword;
    to = end;
  }

  return from === undefined ? previous : { from, to };
}
