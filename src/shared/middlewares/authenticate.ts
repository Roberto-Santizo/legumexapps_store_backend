import { Request, Response, NextFunction } from "express"
import jwt from "jsonwebtoken"
import { env } from "../../config/env"
import { AppError } from "../errors/AppError"
import { AuthenticatedUser } from "../types/express"

interface AccessTokenPayload {
    sub: number
    type: string
    roleId: number
    roleName: string
    permissions: string[]
}

export async function authenticate(req: Request, _res: Response, next: NextFunction): Promise<void> {
    const header = req.headers.authorization
    if (!header?.startsWith("Bearer ")) {
        next(new AppError(401, "errors.unauthenticated"))
        return
    }

    const token = header.slice("Bearer ".length)

    try {
        const payload = jwt.verify(token, env.jwtSecret, { algorithms: ["HS256"] }) as unknown as AccessTokenPayload
        if (payload.type !== "staff" || !Number.isSafeInteger(payload.sub) || payload.sub <= 0) {
            next(new AppError(401, "errors.unauthenticated"))
            return
        }

        // Si la base no responde se sigue negando el acceso, pero con 503 y no 401: un fallo pasajero de la base
        // no es una sesión vencida y no debe sacar al usuario (el frontend cierra la sesión solo con 401).
        let active: boolean
        try {
            active = !!req.app.locals.accountStatus && await req.app.locals.accountStatus.isStaffActive(payload.sub)
        } catch {
            next(new AppError(503, "errors.account_check_unavailable"))
            return
        }
        if (!active) {
            next(new AppError(401, "errors.unauthenticated"))
            return
        }

        const user: AuthenticatedUser = {
            id: payload.sub,
            roleId: payload.roleId,
            roleName: payload.roleName,
            permissions: payload.permissions
        }
        req.user = user
        next()
    } catch {
        next(new AppError(401, "errors.unauthenticated"))
    }
}
