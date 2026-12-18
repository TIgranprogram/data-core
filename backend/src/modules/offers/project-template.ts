import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsObject, IsString, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';

// Внешние документы получают только простой текст, без тегов и управляющих символов.
const plainText = /^(?:[^<>\p{Cs}\p{Cc}]|[\n\r\t])*$/u;

export class ProjectTemplate {
  @ApiProperty({ enum: ['classic', 'compact', 'photo'] })
  @IsIn(['classic', 'compact', 'photo']) layout!: 'classic' | 'compact' | 'photo';
  @ApiProperty() @Matches(/^#[\da-f]{6}$/i) accent!: string;
  @ApiProperty() @IsInt() @Min(8) @Max(12) fontSize!: number;
  @ApiProperty({ enum: ['left', 'right'] }) @IsIn(['left', 'right']) photoSide!: 'left' | 'right';
  @ApiProperty() @IsString() @MaxLength(1000) @Matches(plainText) payment!: string;
  @ApiProperty() @IsString() @MaxLength(1000) @Matches(plainText) delivery!: string;
  @ApiProperty() @IsString() @MaxLength(1000) @Matches(plainText) warranty!: string;
  @ApiProperty() @IsString() @MaxLength(1000) @Matches(plainText) details!: string;
}

export class ProjectTemplateEdit {
  @ApiProperty() @IsInt() @Min(0) version!: number;
  @ApiProperty({ type: ProjectTemplate }) @IsObject() @ValidateNested() @Type(() => ProjectTemplate)
  template!: ProjectTemplate;
}

export function defaultProjectTemplate(company = ''): ProjectTemplate {
  // Начальные настройки. Сохранённый шаблон по ID имеет приоритет над названием.
  const key = company.toLowerCase().replace(/[^а-яёa-z0-9]/g, '').replace(/^ооо/, '');
  const letter = key === 'приватдеал', sheet = key === 'ссю' || key === 'спортстройюг';
  return {
    layout: letter ? 'compact' : sheet ? 'photo' : 'classic', accent: letter ? '#147362' : sheet ? '#A74524' : '#245182',
    fontSize: 10, photoSide: letter ? 'right' : 'left',
    payment: '', delivery: '', warranty: '', details: '',
  };
}
