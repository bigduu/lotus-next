const unary = {
  round: Math.round,
  ceil: Math.ceil,
  floor: Math.floor,
  abs: Math.abs,
}

const binary = {
  "+": (a: number, b: number) => a + b,
  "-": (a: number, b: number) => a - b,
  "*": (a: number, b: number) => a * b,
  "/": (a: number, b: number) => a / b,
  "%": (a: number, b: number) => a % b,
  min: Math.min,
  max: Math.max,
  ">": (a: number, b: number) => Number(a > b),
  "<": (a: number, b: number) => Number(a < b),
  ">=": (a: number, b: number) => Number(a >= b),
  "<=": (a: number, b: number) => Number(a <= b),
  "==": (a: number, b: number) => Number(a === b),
}

export type Expression =
  | number
  | string
  | [keyof typeof unary, Expression]
  | [keyof typeof binary, Expression, Expression]
  | ["if", Expression, Expression, Expression]

const maxDepth = 8
const maxNodes = 64

export function validId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(value) &&
    value !== "prototype" && !Object.hasOwn(Object.prototype, value)
}

/** Strings only name previously declared numeric controls or values within this answer. */
export function readExpression(input: unknown, ids: ReadonlySet<string>): Expression | null {
  let remaining = maxNodes
  function visit(node: unknown, depth: number): node is Expression {
    if (depth > maxDepth || --remaining < 0) return false
    if (typeof node === "number") return Number.isFinite(node)
    if (validId(node)) return ids.has(node)
    if (!Array.isArray(node) || typeof node[0] !== "string") return false
    const op = node[0]
    const arity = op === "if" ? 3 : Object.hasOwn(unary, op) ? 1 : Object.hasOwn(binary, op) ? 2 : 0
    if (!arity || node.length !== arity + 1) return false
    for (let i = 1; i <= arity; i++) {
      if (!visit(node[i], depth + 1)) return false
    }
    return true
  }
  return visit(input, 1) ? input : null
}

/** Reject non-finite intermediates. Only the active branch of a conditional reads signals. */
export function evaluate(expression: Expression, read: (id: string) => number): number | null {
  let remaining = maxNodes
  function visit(node: Expression, depth: number): number | null {
    if (depth > maxDepth || --remaining < 0) return null
    if (typeof node === "number") return Number.isFinite(node) ? node : null
    if (typeof node === "string") {
      const value = read(node)
      return Number.isFinite(value) ? value : null
    }
    const first = visit(node[1], depth + 1)
    if (first === null) return null
    if (node.length === 2) return unary[node[0]](first)
    if (node[0] === "if") return visit(first !== 0 ? node[2] : node[3], depth + 1)
    const second = visit(node[2], depth + 1)
    if (second === null) return null
    const result = binary[node[0]](first, second)
    return Number.isFinite(result) ? result : null
  }
  return visit(expression, 1)
}
