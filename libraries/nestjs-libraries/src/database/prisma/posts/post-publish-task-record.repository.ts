import { Injectable } from '@nestjs/common';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { PostPublishTaskStatus } from '@prisma/client';

export interface ListPublishTaskRecordsQuery {
  page?: number;
  pageSize?: number;
  state?: PostPublishTaskStatus | string;
  postId?: string;
  search?: string;
}

@Injectable()
export class PostPublishTaskRecordRepository {
  constructor(
    private readonly _records: PrismaRepository<'postPublishTaskRecord'>,
  ) {}

  create(data: any) {
    return this._records.model.postPublishTaskRecord.create({ data });
  }

  update(id: string, organizationId: string, data: any) {
    return this._records.model.postPublishTaskRecord.update({
      where: { id, organizationId },
      data,
    });
  }

  countByScheduleKey(scheduleKey: string) {
    return this._records.model.postPublishTaskRecord.count({
      where: { scheduleKey },
    });
  }

  findLatestAccepted(scheduleKey: string) {
    return this._records.model.postPublishTaskRecord.findFirst({
      where: {
        scheduleKey,
        externalId: { not: null },
        status: {
          in: [
            PostPublishTaskStatus.PUBLISHED,
            PostPublishTaskStatus.PENDING,
            PostPublishTaskStatus.CONFIRMED,
            PostPublishTaskStatus.COMPLETED,
            PostPublishTaskStatus.DEDUPED,
          ],
        },
      },
      orderBy: [{ completedAt: 'desc' }, { createdAt: 'desc' }],
    });
  }

  findByScheduleKey(scheduleKey: string) {
    return this._records.model.postPublishTaskRecord.findMany({
      where: { scheduleKey },
      orderBy: [{ sequence: 'asc' }, { createdAt: 'asc' }],
    });
  }

  findByPost(organizationId: string, postId: string) {
    return this._records.model.postPublishTaskRecord.findMany({
      where: { organizationId, postId },
      orderBy: [{ createdAt: 'desc' }],
    });
  }

  async list(organizationId: string, query: ListPublishTaskRecordsQuery) {
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 25));
    const search = query.search?.trim();
    const where: any = {
      organizationId,
      ...(query.postId ? { postId: query.postId } : {}),
      ...(query.state ? { status: query.state as PostPublishTaskStatus } : {}),
      ...(search
        ? {
            OR: [
              { externalId: { contains: search, mode: 'insensitive' } },
              { releaseId: { contains: search, mode: 'insensitive' } },
              { releaseURL: { contains: search, mode: 'insensitive' } },
              { workflowId: { contains: search, mode: 'insensitive' } },
              { attemptKey: { contains: search, mode: 'insensitive' } },
              { post: { content: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };

    const [total, items] = await Promise.all([
      this._records.model.postPublishTaskRecord.count({ where }),
      this._records.model.postPublishTaskRecord.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          post: {
            select: {
              id: true,
              content: true,
              state: true,
              publishDate: true,
              scheduleTimezoneName: true,
              scheduleRevision: true,
              releaseId: true,
              releaseURL: true,
              integration: {
                select: {
                  id: true,
                  name: true,
                  providerIdentifier: true,
                  picture: true,
                },
              },
            },
          },
        },
      }),
    ]);

    return { total, page, pageSize, items };
  }

  markOpenAttemptsSuperseded(postId: string, exceptScheduleKey?: string) {
    return this._records.model.postPublishTaskRecord.updateMany({
      where: {
        postId,
        ...(exceptScheduleKey
          ? { scheduleKey: { not: exceptScheduleKey } }
          : {}),
        status: {
          in: [
            PostPublishTaskStatus.QUEUED,
            PostPublishTaskStatus.CLAIMED,
            PostPublishTaskStatus.PENDING,
          ],
        },
      },
      data: {
        status: PostPublishTaskStatus.SUPERSEDED,
        completedAt: new Date(),
        error: 'The schedule was rescheduled before this attempt completed',
      },
    });
  }

  async markPostCompleted(
    organizationId: string,
    postId: string,
    releaseId: string,
    releaseURL: string,
  ) {
    const records = await this._records.model.postPublishTaskRecord.findMany({
      where: {
        organizationId,
        postId,
        status: {
          in: [
            PostPublishTaskStatus.CLAIMED,
            PostPublishTaskStatus.PUBLISHED,
            PostPublishTaskStatus.PENDING,
            PostPublishTaskStatus.CONFIRMED,
          ],
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    await Promise.all(
      records.map((record) =>
        this.update(record.id, organizationId, {
          status: PostPublishTaskStatus.COMPLETED,
          externalId: record.externalId || releaseId,
          releaseId: record.releaseId || releaseId,
          releaseURL: record.releaseURL || releaseURL,
          completedAt: record.completedAt || new Date(),
        }),
      ),
    );
  }

  markPostFailed(organizationId: string, postId: string, error: string) {
    return this._records.model.postPublishTaskRecord.updateMany({
      where: {
        organizationId,
        postId,
        status: {
          in: [
            PostPublishTaskStatus.QUEUED,
            PostPublishTaskStatus.CLAIMED,
            PostPublishTaskStatus.PUBLISHED,
            PostPublishTaskStatus.PENDING,
            PostPublishTaskStatus.CONFIRMED,
          ],
        },
      },
      data: {
        status: PostPublishTaskStatus.UNKNOWN,
        error: error.slice(0, 4000),
        completedAt: new Date(),
      },
    });
  }
}
