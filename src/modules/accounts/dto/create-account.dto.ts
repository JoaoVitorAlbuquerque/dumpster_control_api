import { ApiProperty } from '@nestjs/swagger';
import { Role } from '@prisma/client';
import {
  IsEmail,
  IsEnum,
  IsNotEmpty,
  IsString,
} from 'class-validator';

export class CreateAccountDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  name: string;

  @ApiProperty({ description: 'CPF usado somente no cadastro e autenticação.' })
  @IsString()
  @IsNotEmpty()
  cpf: string;

  @ApiProperty()
  @IsEmail()
  email: string;

  @ApiProperty({ enum: [Role.ADMIN, Role.OPERATOR, Role.USER] })
  @IsEnum(Role)
  role: Role;
}
