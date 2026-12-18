import { Type } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';
import { ProjectTemplate } from './project-template';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsInt, IsMongoId, IsNumber, IsObject, IsString, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';

export class ProjectVersion {
  @ApiProperty() @IsInt() @Min(1) version!: number;
}

export class ProjectDraftSelection extends ProjectVersion {
  @ApiProperty() @IsString() @Matches(/^[0-9a-f]{64}$/) planHash!: string;
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ArrayUnique()
  @IsString({ each: true }) @MaxLength(128, { each: true }) @Matches(/\S/, { each: true })
  sourceKeys!: string[];
}

export class ProjectTemplatePreview extends ProjectVersion {
  @ApiProperty() @IsMongoId() companyId!: string;
  @ApiProperty({ type: ProjectTemplate }) @IsObject() @ValidateNested() @Type(() => ProjectTemplate)
  template!: ProjectTemplate;
}

export class ProjectCompany {
  @ApiProperty() @IsMongoId() companyId!: string;
  @ApiProperty() @IsNumber({ maxDecimalPlaces: 2 }) @Min(-50) @Max(200) markupPct!: number;
  @ApiProperty({ type: ProjectTemplate, required: false }) @ValidateIf((_, v) => v !== undefined)
  @IsObject() @ValidateNested() @Type(() => ProjectTemplate) template?: ProjectTemplate;
}

export class ProjectLine {
  @ApiProperty() @IsString() @MaxLength(128) sourceKey!: string;
  @ApiProperty() @IsString() @Matches(/\S/) @MaxLength(300) name!: string;
  @ApiProperty() @IsString() @MaxLength(1000) description!: string;
  @ApiProperty() @IsString() @Matches(/\S/) @MaxLength(20) unit!: string;
  @ApiProperty() @IsNumber({ maxDecimalPlaces: 3 }) @Min(0.001) @Max(1000000) quantity!: number;
  @ApiProperty({ type: String, nullable: true }) @ValidateIf((_, v) => v !== null) @IsMongoId() productId!: string | null;
  @ApiProperty({ type: Number, nullable: true }) @ValidateIf((_, v) => v !== null)
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(1e9) basePrice!: number | null;
  @ApiProperty() @IsNumber({ maxDecimalPlaces: 2 }) @Min(-50) @Max(200) markupPct!: number;
  @ApiProperty() @IsString() @MaxLength(300) priceSource!: string;
  @ApiProperty() @IsString() @MaxLength(2048) priceUrl!: string;
  @ApiProperty() @IsString() @MaxLength(1000) review!: string;
}

export class ProjectEdit extends ProjectVersion {
  @ApiProperty() @IsString() @MaxLength(300) customer!: string;
  @ApiProperty({ type: [ProjectCompany] }) @IsArray() @ArrayMaxSize(10) @IsObject({ each: true })
  @ValidateNested({ each: true }) @Type(() => ProjectCompany) companies!: ProjectCompany[];
  @ApiProperty({ type: [ProjectLine] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @IsObject({ each: true })
  @ValidateNested({ each: true }) @Type(() => ProjectLine) lines!: ProjectLine[];
}
