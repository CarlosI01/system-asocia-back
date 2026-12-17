import { z } from 'zod'

export const setMemberRolesSchema = z
  .object({
    roleCodes: z.array(z.string().trim().min(1).max(60)).min(1).max(20).optional(),
    roleIds: z.array(z.string().uuid()).min(1).max(20).optional(),
    reason: z.string().trim().max(500).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const hasCodes = data.roleCodes !== undefined
    const hasIds = data.roleIds !== undefined

    if (hasCodes === hasIds) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [],
        message: 'Debe enviar exactamente uno de roleCodes o roleIds.',
      })
    }
  })

export type SetMemberRolesInput = z.infer<typeof setMemberRolesSchema>
