import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { PrismaService } from '../src/database/prisma.service';
import { IncidentsService } from '../src/modules/incidents/incidents.service';
import { WorkOrdersService } from '../src/modules/work-orders/work-orders.service';

const enabled = process.env.RUN_DB_INTEGRATION === 'true';

void describe('PostgreSQL integration', { skip: !enabled }, () => {
  let prisma: PrismaService;

  void before(async () => {
    prisma = new PrismaService();
    await prisma.onModuleInit();
  });

  void it('exposes the seeded operational catalog and readings', async () => {
    const [areas, sensors, readings, incidents, teams, users, workOrders] = await Promise.all([
      prisma.area.count(),
      prisma.sensor.count(),
      prisma.reading.count(),
      prisma.incident.count(),
      prisma.team.count(),
      prisma.user.count(),
      prisma.workOrder.count(),
    ]);

    assert.equal(areas, 3);
    assert.equal(sensors, 6);
    assert.ok(readings >= 72);
    assert.ok(incidents >= 6);
    assert.equal(teams, 2);
    assert.equal(users, 2);
    assert.ok(workOrders >= 4);
  });

  void it('keeps the partial active-incident uniqueness invariant', async () => {
    const active = await prisma.incident.groupBy({
      by: ['sensorId'],
      where: { status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
      _count: { sensorId: true },
    });

    assert.ok(active.every((item) => item._count.sensorId === 1));
  });

  void it('loads both paginated lists without overlapping queries on one pg connection', async (t) => {
    const warnings: string[] = [];
    const onWarning = (warning: Error) => {
      if (warning.name === 'DeprecationWarning' && warning.message.includes('client.query()')) {
        warnings.push(warning.message);
      }
    };
    process.on('warning', onWarning);
    t.after(() => process.off('warning', onWarning));

    const page = { page: 1, pageSize: 2 };
    const [incidents, orders] = await Promise.all([
      new IncidentsService(prisma).list(page),
      new WorkOrdersService(prisma).list(page),
    ]);

    assert.deepEqual(warnings, []);
    assert.equal(incidents.data.length, 2);
    assert.ok(incidents.meta.total >= 6);
    assert.ok(incidents.data.every((row) => row.areaName && row.sensorCode));
    assert.equal(orders.data.length, 2);
    assert.ok(orders.meta.total >= 4);
    assert.ok(orders.data.every((row) => row.createdBy));
  });

  void after(async () => {
    await prisma.onModuleDestroy();
  });
});
