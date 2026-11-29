import { Transform } from 'class-transformer';
import { IsDateString, IsEmail, IsEnum, IsString, Length, Matches, MaxLength, MinLength } from 'class-validator';

export enum PlatformDto {
  steam = 'steam',
  epic = 'epic',
  psn = 'psn',
  xbox = 'xbox',
}

export class RegisterDto {
  @IsString()
  @Length(3, 120, { message: 'Informe o nome completo' })
  fullName: string;

  @Transform(({ value }) => String(value ?? '').trim().toLowerCase())
  @IsEmail({}, { message: 'E-mail inválido' })
  email: string;

  @IsString()
  @MinLength(8, { message: 'A senha precisa ter pelo menos 8 caracteres' })
  @MaxLength(100)
  password: string;

  @IsDateString({}, { message: 'Data de nascimento inválida' })
  dob: string;

  @Transform(({ value }) => String(value ?? '').trim().toUpperCase())
  @Matches(/^[A-Z]{2}$/, { message: 'País inválido' })
  countryCode: string;

  @IsEnum(PlatformDto, { message: 'Plataforma inválida' })
  platform: PlatformDto;

  @Transform(({ value }) => String(value ?? '').trim())
  @Matches(/^[A-Za-z0-9_\-]{2,30}$/, { message: 'Nickname inválido' })
  nickname: string;
}

export class LoginDto {
  @Transform(({ value }) => String(value ?? '').trim().toLowerCase())
  @IsEmail({}, { message: 'E-mail inválido' })
  email: string;

  @IsString()
  password: string;
}
