import { Body, Controller, Get, Header, Headers, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CurrentUser, type AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { ExceptionItemDto, ExceptionListDto, ExceptionQuery, ResolveExceptionDto } from './dto/exception.dto';
import { ExceptionJournalService } from './exception-journal.service';

@ApiTags('Ошибки клиента')
@Controller('client-errors/exceptions')
export class ExceptionJournalController {
  constructor(private readonly journal: ExceptionJournalService) {}

  @Get() @Roles('manager', 'admin') @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Случаи, переданные на разбор, от новых к старым' })
  @ApiOkResponse({ type: ExceptionListDto, description: 'Доступ менеджера ограничен его случаями.' })
  list(@Query() q: ExceptionQuery, @CurrentUser() actor: AuthenticatedUser, @Headers('host') host: string) {
    return this.journal.list(q, actor, host);
  }

  @Post(':id/resolve') @HttpCode(200) @Roles('admin') @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Сохранить решение и ожидаемый результат по версии открытого случая' })
  @ApiOkResponse({ type: ExceptionItemDto, description: 'Точный повтор той же операции возвращает сохранённую карточку.' })
  @ApiResponse({ status: 409, description: 'Версия устарела или сохранено другое решение.' })
  resolve(@Param('id') id: string, @Body() input: ResolveExceptionDto, @CurrentUser() actor: AuthenticatedUser, @Headers('host') host: string) {
    return this.journal.resolve(id, input, actor, host);
  }
}
