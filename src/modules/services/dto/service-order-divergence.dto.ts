import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class OpenDivergenceDto {
  @ApiProperty({
    description:
      'Por que a OS não pode seguir. Fica registrado na timeline e bloqueia a transição até ser resolvido.',
    example: 'Endereço não localizado; morador informou número errado.',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason: string;
}

export class ResolveDivergenceDto {
  @ApiPropertyOptional({
    description: 'Como a pendência foi resolvida.',
    example: 'Contato refeito com o solicitante; endereço corrigido.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  resolution?: string;
}
