import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { DOCUMENT_KINDS, MAX_SOURCE_GROUPS, type MaxSourceGroup, type ReviewReason, REVIEW_REASONS, REVIEW_SOURCES, type RoutedReviewCase } from './document-review.dto';

@Schema({ collection: 'supplydocumentreviewcases', softDelete: false, timestamps: true, versionKey: false })
export class DocumentReviewCase {
  _id!: Types.ObjectId;
  @Prop({required:true}) owner!: string;
  @Prop({required:true}) initialHash!: string;
  @Prop({type:String, enum:REVIEW_SOURCES, required:true}) source!: typeof REVIEW_SOURCES[number];
  @Prop({required:true}) sourceKey!: string;
  @Prop({type:[String],enum:MAX_SOURCE_GROUPS,default:undefined}) sourceGroups?: MaxSourceGroup[];
  @Prop({type:String, enum:DOCUMENT_KINDS, required:true}) kind!: typeof DOCUMENT_KINDS[number];
  @Prop({type:String, enum:REVIEW_REASONS, required:true}) reason!: ReviewReason;
  @Prop({required:true}) revision!: number;
  @Prop() supplier?: string;
  @Prop() order?: string;
  @Prop() number?: string;
  @Prop() date?: string;
  @Prop() note?: string;
}
export const DocumentReviewCaseSchema = SchemaFactory.createForClass(DocumentReviewCase);
DocumentReviewCaseSchema.index({ owner: 1, reason: 1, createdAt: -1, _id: -1 });
DocumentReviewCaseSchema.index({ reason: 1, createdAt: -1, _id: -1 });

/** Одна квитанция на команду. Хранит выбор, исходную колонку и результат каждой строки. */
@Schema({ collection: 'supplydocumentreviewdecisions', softDelete: false, timestamps: true, versionKey: false })
export class DocumentReviewDecision {
  @Prop({type:String}) _id!: string;
  @Prop({required:true}) actor!: string;
  @Prop() actorName?: string;
  createdAt!: Date;
  @Prop({required:true}) requestId!: string;
  @Prop({required:true}) requestHash!: string;
  @Prop({required:true}) note!: string;
  @Prop({type:[Object], required:true}) items!: (RoutedReviewCase & {previousReason: ReviewReason})[];
}
export const DocumentReviewDecisionSchema = SchemaFactory.createForClass(DocumentReviewDecision);
DocumentReviewDecisionSchema.index({ 'items.id': 1, createdAt: -1, _id: -1 });
