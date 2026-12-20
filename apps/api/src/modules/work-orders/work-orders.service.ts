import { ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Environment } from '../../config/environment';
import { esCL, type Priority, type WorkOrderStatus } from '@faena/contracts';
import { PrismaService } from '../../database/prisma.service';
import type { Prisma } from '../../generated/prisma/client';
import type { AuthenticatedUser } from '../auth/auth.types';
import { canAdvanceWorkOrder, canAssignWorkOrder } from './domain/work-order.rules';

type WorkOrderFilters = {
  page: number;
  pageSize: number;
  status?: WorkOrderStatus[];
  teamId?: string;
  incidentId?: string;
  priority?: Priority;
  q?: string;
  createdFrom?: string;
  createdTo?: string;
  sortBy?: 'createdAt' | 'priority' | 'status';
  sortDirection?: 'asc' | 'desc';
};
type WorkOrderWithRelations = Prisma.WorkOrderGetPayload<{
  include: { team: true; createdBy: true; incident: true };
}>;

// Public demo: visitors share one database, so it cannot grow without bound.
export const DEMO_MAX_WORK_ORDERS = 200;

@Injectable()
export class WorkOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly config?: ConfigService<Environment, true>,
  ) {}

  async list(filters: WorkOrderFilters) {
    const where: Prisma.WorkOrderWhereInput = {
      ...(filters.status?.length ? { status: { in: filters.status } } : {}),
      ...(filters.teamId ? { teamId: filters.teamId } : {}),
      ...(filters.incidentId ? { incidentId: filters.incidentId } : {}),
      ...(filters.priority ? { priority: filters.priority } : {}),
      ...(filters.q
        ? {
            OR: [
              { title: { contains: filters.q, mode: 'insensitive' } },
              { description: { contains: filters.q, mode: 'insensitive' } },
              { team: { name: { contains: filters.q, mode: 'insensitive' } } },
            ],
          }
        : {}),
      ...(filters.createdFrom || filters.createdTo
        ? {
            createdAt: {
              ...(filters.createdFrom ? { gte: new Date(filters.createdFrom) } : {}),
              ...(filters.createdTo ? { lte: new Date(filters.createdTo) } : {}),
            },
          }
        : {}),
    };
    const sortBy = filters.sortBy ?? 'createdAt';
    const sortDirection = filters.sortDirection ?? 'desc';
    const [data, total] = await this.prisma.$transaction([
      this.prisma.workOrder.findMany({
        where,
        relationLoadStrategy: 'join',
        include: this.include(),
        orderBy: { [sortBy]: sortDirection },
        skip: (filters.page - 1) * filters.pageSize,
        take: filters.pageSize,
      }),
      this.prisma.workOrder.count({ where }),
    ]);
    return {
      data: data.map((order) => this.toResponse(order)),
      meta: {
        page: filters.page,
        pageSize: filters.pageSize,
        total,
        totalPages: Math.ceil(total / filters.pageSize),
      },
    };
  }

  async findById(id: string) {
    const order = await this.prisma.workOrder.findUnique({
      where: { id },
      include: this.include(),
    });
    if (!order)
      throw new NotFoundException({
        code: 'WORK_ORDER_NOT_FOUND',
        message: esCL.api.workOrderNotFound,
      });
    return this.toResponse(order);
  }

  async create(
    input: { title: string; description?: string; priority: Priority; incidentId?: string },
    user: AuthenticatedUser,
  ) {
    if (
      this.config?.get('DEMO_LOGIN', { infer: true }) &&
      (await this.prisma.workOrder.count()) >= DEMO_MAX_WORK_ORDERS
    )
      throw new ConflictException({ code: 'DEMO_LIMIT', message: esCL.api.demoLimit });
    if (
      input.incidentId &&
      !(await this.prisma.incident.findUnique({ where: { id: input.incidentId } }))
    )
      throw new NotFoundException({
        code: 'INCIDENT_NOT_FOUND',
        message: esCL.api.incidentNotFound,
      });
    const order = await this.prisma.workOrder.create({
      data: {
        title: input.title,
        description: input.description,
        priority: input.priority,
        incidentId: input.incidentId,
        createdById: user.id,
      },
      include: this.include(),
    });
    return this.toResponse(order);
  }

  async assign(id: string, teamId: string, user: AuthenticatedUser) {
    const [order, team] = await Promise.all([
      this.prisma.workOrder.findUnique({ where: { id } }),
      this.prisma.team.findUnique({ where: { id: teamId } }),
    ]);
    if (!order)
      throw new NotFoundException({
        code: 'WORK_ORDER_NOT_FOUND',
        message: esCL.api.workOrderNotFound,
      });
    if (!team || !team.active)
      throw new NotFoundException({ code: 'TEAM_NOT_FOUND', message: esCL.api.teamNotFound });
    if (!canAssignWorkOrder(order.status))
      throw new ConflictException({
        code: 'INVALID_WORK_ORDER_TRANSITION',
        message: esCL.api.onlyOpenOrdersCanBeAssigned,
      });
    await this.prisma.workOrder.update({
      where: { id },
      data: { status: 'ASSIGNED', teamId, assignedAt: new Date(), assignedById: user.id },
    });
    return this.findById(id);
  }

  async changeStatus(id: string, status: WorkOrderStatus, user: AuthenticatedUser) {
    const order = await this.prisma.workOrder.findUnique({ where: { id } });
    if (!order)
      throw new NotFoundException({
        code: 'WORK_ORDER_NOT_FOUND',
        message: esCL.api.workOrderNotFound,
      });
    if (!canAdvanceWorkOrder(order.status, status))
      throw new ConflictException({
        code: 'INVALID_WORK_ORDER_TRANSITION',
        message: esCL.api.workOrderTransition(order.status, status),
      });
    const now = new Date();
    const data =
      status === 'IN_PROGRESS'
        ? { status, startedAt: now, startedById: user.id }
        : { status, closedAt: now, closedById: user.id };
    await this.prisma.workOrder.update({ where: { id }, data });
    return this.findById(id);
  }

  private include() {
    return { team: true, createdBy: true, incident: true } as const;
  }

  private toResponse(order: WorkOrderWithRelations): Record<string, unknown> {
    return {
      id: order.id,
      title: order.title,
      description: order.description,
      priority: order.priority,
      status: order.status,
      incidentId: order.incidentId,
      teamId: order.teamId,
      teamName: order.team?.name ?? null,
      createdBy: order.createdBy.name,
      assignedAt: order.assignedAt?.toISOString() ?? null,
      startedAt: order.startedAt?.toISOString() ?? null,
      closedAt: order.closedAt?.toISOString() ?? null,
      createdAt: order.createdAt.toISOString(),
    };
  }
}
