export type ErrorDetails = Record<string, string[]> | Array<Record<string, unknown>> | undefined

export class AppError extends Error {
  public readonly statusCode: number
  public readonly code: string
  public readonly details?: ErrorDetails
  public readonly isOperational: boolean

  constructor(statusCode: number, code: string, message: string, details?: ErrorDetails) {
    super(message)
    this.name = 'AppError'
    this.statusCode = statusCode
    this.code = code
    this.details = details
    this.isOperational = true
    Error.captureStackTrace(this, this.constructor)
  }
}
