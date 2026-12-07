import { z } from "zod"

export const catalogIdParamSchema = z.object({ id: z.coerce.number().int().positive() }).strict()
