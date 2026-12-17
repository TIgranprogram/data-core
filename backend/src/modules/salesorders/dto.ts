import { LegalBundleDto } from '../../common/legal/legal.dto';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, ValidateIf, ValidateNested, ArrayMaxSize, IsIn, IsMongoId, IsOptional, IsString, Length } from 'class-validator';
import { ORDER_PRIORITIES, ORDER_STAGES, type OrderPriority, type OrderStage } from '../../common/text/order-key';

/** Шапка заказа заказчика. Даты: ГГГГ-ММ-ДД / ДД.ММ.ГГГГ, '' — очистить; текст '' — очистить. */
export class SalesOrderDto {
  @ApiPropertyOptional({ description: 'Проверить распределение перед сменой этапа в Рабочем месте' }) @IsOptional() @IsBoolean() requireDistribution?: boolean;
  @ApiPropertyOptional({enum:['unassigned','new','existing']}) @IsOptional() @IsIn(['unassigned','new','existing']) productionAssignment?: 'unassigned'|'new'|'existing';
  @ApiPropertyOptional() @IsOptional() @IsMongoId() counterpartyId?: string|null;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1,100) intakeUid?: string;
  @ApiPropertyOptional({type:LegalBundleDto}) @IsOptional() @ValidateNested() @Type(()=>LegalBundleDto) initialLegal?: LegalBundleDto;
  @ApiPropertyOptional({ description: '№ договора (обязателен при создании)' }) @IsOptional() @IsString() @Length(0, 50) orderNo?: string;
  @ApiPropertyOptional({ description: 'Наша компания по id (organizations)' }) @IsOptional() @IsMongoId() companyId?: string;
  @ApiPropertyOptional({ description: 'Наша компания по названию: СИЮ / ССЮ; "" — без компании' }) @IsOptional() @IsString() @Length(0, 200) companyName?: string;
  @ApiPropertyOptional({ description: 'Заказчик' }) @IsOptional() @IsString() @Length(0, 300) customer?: string;
  @ApiPropertyOptional({ description: 'Предмет заказа / контракта' }) @IsOptional() @IsString() @Length(0, 1000) title?: string;
  @ApiPropertyOptional({ description: 'Форма оплаты: б/р, б/р 30%, нал…' }) @IsOptional() @IsString() @Length(0, 50) paymentForm?: string;
  @ApiPropertyOptional({ description: '№ госконтракта' }) @IsOptional() @IsString() @Length(0, 100) contractNo?: string;
  @ApiPropertyOptional({ description: '№ заказа (производства), например 21-26; один № у нескольких договоров — один заказ; "" снимает' }) @IsOptional() @IsString() @Length(0, 50) productionNo?: string;
  @ApiPropertyOptional({ description: 'Дата контракта' }) @IsOptional() @IsString() @Length(0, 30) contractDate?: string;
  @ApiPropertyOptional({ description: 'Дата отгрузки' }) @IsOptional() @IsString() @Length(0, 30) shipDate?: string;
  @ApiPropertyOptional({ description: 'Срок изготовления' }) @IsOptional() @IsString() @Length(0, 30) productionDeadline?: string;
  @ApiPropertyOptional({ description: 'Окончание поставки' }) @IsOptional() @IsString() @Length(0, 30) deliveryDeadline?: string;
  @ApiPropertyOptional({ enum: ORDER_STAGES, description: 'new | production | ready | partly | shipped | closed | cancelled' }) @IsOptional() @IsIn(ORDER_STAGES as unknown as string[]) stage?: OrderStage;
  @ApiPropertyOptional({ description: 'Причина возврата на прежний этап (обязательна при шаге назад; только admin)' }) @IsOptional() @IsString() @Length(0, 500) stageReason?: string;
  @ApiPropertyOptional({ enum: ORDER_PRIORITIES, description: 'urgent | high | normal | low; "" — снять (= обычный)' }) @IsOptional() @IsIn([...ORDER_PRIORITIES, '']) priority?: OrderPriority | '';
  @ApiPropertyOptional({ description: 'Ответственный менеджер — сотрудник (persons.id); "" — снять' }) @IsOptional() @IsString() @Length(0, 30) responsibleId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 5000) notes?: string;
  @ApiPropertyOptional({ description: 'Ключ клиента — повтор не создаёт дубль' }) @IsOptional() @IsString() @Length(1, 100) clientUid?: string;
  @ApiPropertyOptional({ description: 'id КП, из которого создан договор' }) @IsOptional() @IsMongoId() offerId?: string;
  @ApiPropertyOptional({ description: 'Номер КП для отображения' }) @IsOptional() @IsString() @Length(0, 50) offerNo?: string;
  @ApiPropertyOptional({ description: 'true — проверить обязательные поля формы приложения: № договора, № заказа, заказчик, наша компания (импорт и договоры «без заказа» шлют без флага)' }) @IsOptional() @IsBoolean() requireFields?: boolean;
}

export class MatchPickDto {
  @ApiPropertyOptional() @IsMongoId() lineId!: string;
  @ApiPropertyOptional({ description: 'null — оставить без изделия' }) @ValidateIf((_, v) => v !== null) @IsMongoId() productId!: string | null;
}

/** ПРЖ-4: подбор изделий для позиций заказа. */
export class MatchProductsDto {
  @ApiPropertyOptional({ description: 'true — записать picks; иначе только предложения' }) @IsOptional() @IsBoolean() apply?: boolean;
  @ApiPropertyOptional({ type: [MatchPickDto] }) @IsOptional() @IsArray() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => MatchPickDto) picks?: MatchPickDto[];
}

/** Этап «ко всем договорам» заказа производства. */
export class ProductionStageDto {
  @ApiPropertyOptional({ type: [String], description: 'Договоры заказа в момент выбора' })
  @IsOptional() @IsArray() @ArrayMaxSize(500) @IsMongoId({ each: true }) expectedOrderIds?: string[];
  @ApiPropertyOptional({ type: [String], description: 'Перевести только выбранные договоры' })
  @IsOptional() @IsArray() @ArrayMaxSize(500) @IsMongoId({ each: true }) selectedOrderIds?: string[];
  @ApiPropertyOptional({ description: 'Проверить распределение перед сменой этапа в Рабочем месте' }) @IsOptional() @IsBoolean() requireDistribution?: boolean;
  @ApiPropertyOptional({ enum: ORDER_STAGES, description: "new | production | ready | partly | shipped | closed" }) @IsIn(ORDER_STAGES as unknown as string[]) stage!: OrderStage;
}

/** Привязка договоров без № к заказу производства. Без `productionNo` — новый заказ. */
export class AssignOrdersDto {
  @ApiPropertyOptional({ description: 'id договоров без № заказа' }) @IsArray() @ArrayMaxSize(200) @IsMongoId({ each: true }) contractIds!: string[];
  @ApiPropertyOptional({ description: '№ существующего заказа; нет — создаётся новый' }) @IsOptional() @IsString() @Length(0, 50) productionNo?: string;
}

/** Перенос договора в другой заказ производства. */
export class MoveContractDto {
  @ApiPropertyOptional({ description: 'id переносимого договора' }) @IsMongoId() contractId!: string;
  @ApiPropertyOptional({ description: '№ заказа, в который переносим (должен существовать)' }) @IsString() @Length(1, 50) toProductionNo!: string;
}
