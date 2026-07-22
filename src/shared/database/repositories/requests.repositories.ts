import { Injectable } from '@nestjs/common';
import { type Prisma } from '@prisma/client';

import { PrismaService } from '../prisma.service';
import { Status } from 'src/modules/requests/entities/Status';

@Injectable()
export class RequestsRepository {
  constructor(private readonly prismaService: PrismaService) {}

  create(createDto: Prisma.RequestCreateArgs) {
    return this.prismaService.client.request.create(createDto);
  }

  findMany(findManyDto: Prisma.RequestFindManyArgs) {
    return this.prismaService.client.request.findMany(findManyDto);
  }

  findUnique(findUniqueDto: Prisma.RequestFindUniqueArgs) {
    return this.prismaService.client.request.findUnique(findUniqueDto);
  }

  findFirst(findFirstDto: Prisma.RequestFindFirstArgs) {
    return this.prismaService.client.request.findFirst(findFirstDto);
  }

  async count(args: Prisma.RequestCountArgs) {
    return this.prismaService.client.request.count(args);
  }

  // async groupBy(args: Prisma.RequestGroupByArgs) {
  //   return this.prismaService.client.request.groupBy(args);
  // }

  async updateStatus(
    requestId: string,
    status: Status,
  ): Promise<Prisma.RequestGetPayload<Prisma.RequestFindUniqueArgs>> {
    return this.prismaService.client.request.update({
      where: { id: requestId },
      data: { status },
    });
  } // Fazer funções para atualizar status, no service. Como exemplo entrar na api da farmfuel no módulo de budget.

  update(updateDto: Prisma.RequestUpdateArgs) {
    return this.prismaService.client.request.update(updateDto);
  }

  delete(deleteDto: Prisma.RequestDeleteArgs) {
    return this.prismaService.client.request.delete(deleteDto);
  }
}
