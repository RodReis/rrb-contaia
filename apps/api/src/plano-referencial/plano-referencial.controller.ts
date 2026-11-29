import { Body, Controller, Get, Param, Post, Put, Query, Req, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { CODIGOS_DE_ERRO, ErroDeDominio } from '@contaia/domain';
import { ExigePermissao, GuardDeAcao } from '../auth/acao.guard';
import { autorDa, tenantDa } from '../auth/contexto-da-sessao';
import { GuardDeEscopoDeEmpresa } from '../auth/escopo';
import { GuardDeCadastro, GuardDeSessao, type RequisicaoAutenticada } from '../auth/sessao.guard';
import { obterCorrelationId } from '../comum/problema';
import { analisar } from '../escritorio/escritorio.dto';
import { atualizarDecisoesReferencialSchema, confirmarCsvReferencialSchema, consultaPlanoReferencialSchema, criarRascunhoReferencialSchema, previaCsvReferencialSchema, publicarReferencialSchema } from './plano-referencial.dto';
import { PlanoReferencialService } from './plano-referencial.service';

@Controller('empresas/:empresaId/plano-referencial')
@UseGuards(GuardDeSessao, GuardDeCadastro, GuardDeAcao, GuardDeEscopoDeEmpresa)
export class PlanoReferencialController {
  constructor(private readonly plano: PlanoReferencialService) {}

  @Get()
  @ExigePermissao('contabil.estrutura_contabil.consultar')
  consultar(@Req() req: RequisicaoAutenticada, @Param('empresaId') empresaId: string, @Query() query: unknown) {
    const filtro = analisar(consultaPlanoReferencialSchema, query);
    return this.plano.consultar({ tenantId: tenantDa(req), usuarioId: autorDa(req).usuarioId }, empresaId,
      filtro.calendarYear, filtro.taxRegime, filtro.specialSituation ?? null);
  }

  @Get('versoes/:mappingId')
  @ExigePermissao('contabil.estrutura_contabil.consultar')
  consultarVersao(@Req() req: RequisicaoAutenticada, @Param('empresaId') empresaId: string,
    @Param('mappingId') mappingId: string) {
    return this.plano.consultarVersao({ tenantId: tenantDa(req), usuarioId: autorDa(req).usuarioId }, empresaId, mappingId);
  }

  @Post('rascunhos')
  @ExigePermissao('contabil.estrutura_contabil.manter_plano_contas')
  criarRascunho(@Req() req: RequisicaoAutenticada, @Param('empresaId') empresaId: string, @Body() body: unknown) {
    const dados = analisar(criarRascunhoReferencialSchema, body);
    return this.plano.criarRascunho({ tenantId: tenantDa(req), usuarioId: autorDa(req).usuarioId }, empresaId,
      dados, obterCorrelationId(req));
  }

  @Put('rascunhos/:mappingId/decisoes')
  @ExigePermissao('contabil.estrutura_contabil.manter_plano_contas')
  atualizarDecisoes(@Req() req: RequisicaoAutenticada, @Param('empresaId') empresaId: string,
    @Param('mappingId') mappingId: string, @Body() body: unknown) {
    const dados = analisar(atualizarDecisoesReferencialSchema, body);
    return this.plano.atualizarDecisoes({ tenantId: tenantDa(req), usuarioId: autorDa(req).usuarioId }, empresaId,
      mappingId, dados.expectedRevision, dados.decisions, obterCorrelationId(req));
  }

  @Post('rascunhos/:mappingId/csv/previsualizacao')
  @ExigePermissao('contabil.estrutura_contabil.manter_plano_contas')
  @UseInterceptors(FileInterceptor('arquivo', { limits: { fileSize: 10 * 1024 * 1024, files: 1 } }))
  previsualizarCsv(@Req() req: RequisicaoAutenticada, @Param('empresaId') empresaId: string,
    @Param('mappingId') mappingId: string, @Body() body: unknown, @UploadedFile() file?: { buffer: Buffer }) {
    const dados = analisar(previaCsvReferencialSchema, body);
    if (file === undefined) throw new ErroDeDominio(CODIGOS_DE_ERRO.REFERENCE_MAPPING_CSV_INVALID, 'Selecione um arquivo CSV.');
    return this.plano.previsualizarCsv({ tenantId: tenantDa(req), usuarioId: autorDa(req).usuarioId }, empresaId,
      mappingId, dados.expectedRevision, file.buffer, obterCorrelationId(req));
  }

  @Post('rascunhos/:mappingId/csv/confirmacao')
  @ExigePermissao('contabil.estrutura_contabil.manter_plano_contas')
  confirmarCsv(@Req() req: RequisicaoAutenticada, @Param('empresaId') empresaId: string,
    @Param('mappingId') mappingId: string, @Body() body: unknown) {
    const dados = analisar(confirmarCsvReferencialSchema, body);
    return this.plano.confirmarCsv({ tenantId: tenantDa(req), usuarioId: autorDa(req).usuarioId }, empresaId,
      mappingId, dados.previewId, dados.fileHash, dados.expectedRevision, obterCorrelationId(req));
  }

  @Post('rascunhos/:mappingId/validacao')
  @ExigePermissao('contabil.estrutura_contabil.manter_plano_contas')
  validar(@Req() req: RequisicaoAutenticada, @Param('empresaId') empresaId: string,
    @Param('mappingId') mappingId: string, @Body() body: unknown) {
    const dados = analisar(publicarReferencialSchema, body);
    return this.plano.validar({ tenantId: tenantDa(req), usuarioId: autorDa(req).usuarioId }, empresaId,
      mappingId, dados.expectedRevision, obterCorrelationId(req));
  }

  @Post('rascunhos/:mappingId/descarte')
  @ExigePermissao('contabil.estrutura_contabil.manter_plano_contas')
  descartar(@Req() req: RequisicaoAutenticada, @Param('empresaId') empresaId: string,
    @Param('mappingId') mappingId: string, @Body() body: unknown) {
    const dados = analisar(publicarReferencialSchema, body);
    return this.plano.descartar({ tenantId: tenantDa(req), usuarioId: autorDa(req).usuarioId }, empresaId,
      mappingId, dados.expectedRevision, obterCorrelationId(req));
  }

  @Post('rascunhos/:mappingId/publicacao')
  @ExigePermissao('contabil.estrutura_contabil.manter_plano_contas')
  publicar(@Req() req: RequisicaoAutenticada, @Param('empresaId') empresaId: string,
    @Param('mappingId') mappingId: string, @Body() body: unknown) {
    const dados = analisar(publicarReferencialSchema, body);
    return this.plano.publicar({ tenantId: tenantDa(req), usuarioId: autorDa(req).usuarioId }, empresaId,
      mappingId, dados.expectedRevision, obterCorrelationId(req));
  }
}
