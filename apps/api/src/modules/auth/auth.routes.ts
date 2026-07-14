import type { FastifyInstance } from 'fastify'
import * as argon2 from 'argon2'
import { z } from 'zod'
import { prisma } from '../../config/database'
import { env } from '../../config/env'

const LoginBody = z.object({
  email:    z.string().email(),
  password: z.string().min(1),
})

export async function authRoutes(app: FastifyInstance) {
  app.post('/auth/login', async (req, reply) => {
    const body = LoginBody.safeParse(req.body)
    if (!body.success) return reply.status(400).send({ error: 'Email y contraseña requeridos' })

    const { email, password } = body.data

    // Find user across all tenants by email
    const user = await prisma.user.findFirst({ where: { email } })
    if (!user) return reply.status(401).send({ error: 'Credenciales inválidas' })

    const valid = await argon2.verify(user.passwordHash, password)
    if (!valid) return reply.status(401).send({ error: 'Credenciales inválidas' })

    const accessToken = app.jwt.sign(
      { userId: user.id, tenantId: user.tenantId, role: user.role },
      { expiresIn: env.JWT_EXPIRES_IN },
    )

    return reply.send({
      accessToken,
      user: {
        id:       user.id,
        name:     user.name,
        email:    user.email,
        role:     user.role,
        tenantId: user.tenantId,
      },
    })
  })
}
