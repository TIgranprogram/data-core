import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ClientError, ClientErrorSchema } from './client-error.schema';
import { ClientErrorsService } from './client-errors.service';
import { ClientErrorsController } from './client-errors.controller';
import { ClientException, ClientExceptionSchema } from './client-exception.schema';
import { ExceptionJournalService } from './exception-journal.service';
import { ExceptionJournalController } from './exception-journal.controller';

@Module({
  imports: [MongooseModule.forFeature([{ name: ClientError.name, schema: ClientErrorSchema }, { name: ClientException.name, schema: ClientExceptionSchema }])],
  controllers: [ClientErrorsController, ExceptionJournalController],
  providers: [ClientErrorsService, ExceptionJournalService],
  exports: [ClientErrorsService],
})
export class ClientErrorsModule {}
