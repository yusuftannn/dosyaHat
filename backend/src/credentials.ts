import { Algorithm, hash, verify } from '@node-rs/argon2'

export const normalizeEmail = (email: string) => email.trim().toLowerCase()
export const validEmail = (email: string) => email.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z0-9-]+$/.test(email)
export const validId = (value: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
export const validPassword = (value: string) => value.length >= 12 && value.length <= 128
export const hashPassword = (password: string) => hash(password, {
  algorithm: Algorithm.Argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1,
})
export const checkPassword = verify
