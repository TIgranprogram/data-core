import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Product, ProductSchema } from '../../common/catalog/product.schema';
import { ProductService } from './product.service';
import { ProductController } from './product.controller';
import { PurchaseNeedsService } from './purchase-needs.service';
import { Category, CategorySchema } from '../category/category.schema';
import { ProductModule as ProductModuleEntity, ProductModuleSchema } from '../../common/catalog/product-module.schema';
import { Material, MaterialSchema } from '../material/material.schema';
import { QrModule } from '../qr/qr.module';
import { CounterModule } from '../counter/counter.module';
import { CompositionLineService } from '../../common/catalog/composition-line.service';
import { CatalogGraphModule } from '../../common/catalog/catalog-graph.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Product.name, schema: ProductSchema },
      { name: Category.name, schema: CategorySchema },
      { name: ProductModuleEntity.name, schema: ProductModuleSchema },
      { name: Material.name, schema: MaterialSchema },
    ]),
    CounterModule,
    QrModule,
    CatalogGraphModule,
  ],
  controllers: [ProductController],
  providers: [ProductService, CompositionLineService, PurchaseNeedsService],
  exports: [ProductService, PurchaseNeedsService, MongooseModule],
})
export class ProductModule {}
