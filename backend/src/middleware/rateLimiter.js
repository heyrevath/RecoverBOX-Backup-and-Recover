import rateLimit from 'express-rate-limit'
import { config } from '../config/env.js'

export const apiLimiter = rateLimit({
  windowMs: config.rateLimit.windowMs,
  max: config.rateLimit.max,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    error: 'Too Many Requests',
    message: 'Too many requests from this IP, please try again later.',
  },
})

export const mutationLimiter = rateLimit({
  windowMs: config.rateLimit.windowMs,
  max: config.rateLimit.mutationMax,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    error: 'Too Many Requests',
    message: 'Rate limit exceeded for upload or backup operations. Please try again later.',
  },
})
