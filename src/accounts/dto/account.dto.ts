import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Length, Max, MaxLength, Min } from 'class-validator';

export class RequestCodeDto {
  @IsString() @MaxLength(20) mobile: string;
}
export class VerifyCodeDto {
  @IsString() @MaxLength(20) mobile: string;
  @IsString() @Length(4, 12) code: string;
  @IsOptional() @IsString() @MaxLength(60) name?: string;
}
export class UpdateMeDto {
  @IsString() @MaxLength(60) name: string;
}
export class ReviewDto {
  @Type(() => Number) @IsInt() @Min(1) @Max(5) rating: number;
  @IsOptional() @IsString() @MaxLength(1500) body?: string;
}
export class RatingDto {
  @Type(() => Number) @IsInt() @Min(1) @Max(5) rating: number;
}
export class AlertDto {
  /** toman; omit for "any price drop" */
  @IsOptional() @Type(() => Number) @IsInt() @Min(1000) @Max(100_000_000_000) targetPrice?: number;
}
export class ListQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) limit?: number = 10;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number = 0;
}
export class AdminUsersQuery {
  @IsOptional() @IsString() @MaxLength(40) q?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number = 50;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number = 0;
}
export class AdminReviewsQuery {
  @IsOptional() @IsIn(['PENDING', 'APPROVED', 'REJECTED']) status?: 'PENDING' | 'APPROVED' | 'REJECTED' = 'PENDING';
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number = 50;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number = 0;
}
export class BlockUserDto {
  @IsBoolean() blocked: boolean;
}
