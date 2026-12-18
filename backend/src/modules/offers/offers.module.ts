import { ProjectDraftPhotoController } from './project-draft-photo.controller';
import { ProjectParts } from './project-parts';
import { OfferProjectsController } from './offer-projects.controller';
import { OfferProjectsService } from './offer-projects.service';
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuditModule } from '../audit/audit.module';
import { CounterModule } from '../counter/counter.module';
import { IncomesModule } from '../incomes';
import { SalesOrdersModule } from '../salesorders';
import { ShowcaseModule } from '../showcase/showcase.controller';
import { OfferBackgroundsService } from './offer-backgrounds.service';
import { OfferIntakeService } from './offer-intake.service';
import { CommercialOffer, CommercialOfferSchema, OfferBackground, OfferBackgroundSchema } from './offer.schema';
import { OffersController } from './offers.controller';
import { OffersService } from './offers.service';

/** /api/offers — коммерческие предложения (`commercialoffers`) и их фоны PDF (`offerbackgrounds`). */
@Module({
  imports: [MongooseModule.forFeature([{ name: CommercialOffer.name, schema: CommercialOfferSchema }, { name: OfferBackground.name, schema: OfferBackgroundSchema }]), CounterModule, SalesOrdersModule, IncomesModule, AuditModule, ShowcaseModule],
  controllers: [OfferProjectsController, OffersController, ProjectDraftPhotoController],
  providers: [ProjectParts, OfferProjectsService, OffersService, OfferBackgroundsService, OfferIntakeService],
})
export class OffersModule {}
